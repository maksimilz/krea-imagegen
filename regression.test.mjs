// Run from the extension folder with Node 24: node --test regression.test.mjs
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

const stubs = {
    'extensions.js': 'export const extension_settings = {}, getContext = () => {if(globalThis.blockContext) throw Error("manual dispatch"); return globalThis.testContext || {chat:[]};};',
    'script.js': 'export const saveChat=0, saveChatConditional=0, updateMessageBlock=0, saveSettingsDebounced=()=>{}, getRequestHeaders=()=>({});',
    'popup.js': 'export const Popup=0, POPUP_TYPE=0;',
    'RossAscends-mods.js': 'export const humanizedDateTime=()=>0;',
    'utils.js': 'export const saveBase64AsFile=async()=>"/saved.png";',
    'websocket.js': 'export const openComfyProgressSocket=()=>({close(){}}), makeComfyClientId=()=>"test";',
    'chatUi.js': 'export const showKreaProgress=0, hideKreaProgress=()=>{}, kreaRetrySweep=0, setFailedRetryHandler=()=>{}, setKreaProgressMeta=0, setKreaProgressPreview=0, setKreaQueueInfo=()=>{};',
};
registerHooks({
    resolve(id, ctx, next) {
        const name = id.split('/').at(-1);
        if (stubs[name] && (id.startsWith('../') || name !== 'utils.js')) {
            return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stubs[name]) };
        }
        return next(id, ctx);
    },
    load(url, ctx, next) {
        if (url.endsWith('/generation.js')) {
            return { shortCircuit: true, format: 'module', source: readFileSync(new URL(url), 'utf8') + '\nexport {renderWithRetry};' };
        }
        return next(url, ctx);
    },
});
const { getSettings } = await import('./src/utils.js');
const { visualPlan, preparePlan, takePlan, identifyCast, expandVisual, latestScene, frames } = await import('./src/visualMemory.js');
const { buildKrea1PassInstruction: build, buildKreaReminder, KREA_DIRECTIVE_MARKER } = await import('./src/kreaPrompts.js');
const { handlePromptInjection: inject, trackGenerationType } = await import('./src/injection.js');
const { extractKreaTags: parse } = await import('./src/tagParser.js');
const { buildImgTag } = await import('./src/chatStore.js');
const { cancelComfyJob } = await import('./src/comfy.js');
const { renderWithRetry, handleIncomingMessage } = await import('./src/generation.js');
const s = Object.assign(getSettings(), { enabled:true, promptFormat:'prose', promptAngle:'cinematic',
    imageCount:4, autoCount:true, historyPrompts:3, triggerMode:'always', clioStyle:'',
    currentWorkflowName:'Krea2 Turbo.json', compressImages:false, comfyUrl:'http://localhost:8000' });
globalThis.document = { createElement:()=>({get value(){return this.innerHTML;}}) };
globalThis.toastr = { warning(){}, info(){} };
test('formats, framing, style and dimensions', () => {
    for (const promptFormat of ['prose','auto','anima','moss','h3'])
    for (const promptAngle of ['cinematic','pov','auto_pov','portrait'])
    for (const clioStyle of ['', 'test'])
    for (const resolutionMode of ['fixed','auto']) {
        const opts = {...s,promptFormat,promptAngle,clioStyle,resolutionMode};
        const d = build(opts);
        assert.doesNotMatch(d, /undefined|usually 2–3|\{lens\}/);
        assert.equal(d.includes('width="'), resolutionMode === 'auto');
        if (['auto','prose'].includes(promptFormat)) {
            const examples = parse(d).filter(m=>m.prompt!=='...');
            assert.equal(examples.length, 1);
            const n = examples[0].prompt.split(/\s+/).length;
            assert.ok(promptAngle==='portrait' ? n>=70 && n<=140 : n>=80 && n<=160, promptAngle+' '+n);
        }
    }
    assert.match(build({...s, specialImageEnabled:true,specialImagePrompt:'special test'}), /1–3[\s\S]*special test/);
    assert.match(buildKreaReminder({...s,autoCount:false}), /exactly 4/);
});
test('cache prefix, history limit, duplicate injection and quiet turns', async () => {
    const make = color => [{role:'system',content:'prefix'}, {role:'assistant',content:'story'+[1,2,3,4].map(i=>
        buildImgTag('id'+i,{src:'file.png',rawPrompt:'Street. '+color+' hair '+i+'. Sunlight.',style:''})).join('')},
        {role:'user',content:'next'}, {role:'system',content:'tail'}];
    const a=make('red'), b=make('blue');
    await inject({chat:a});
    const once=JSON.stringify(a);
    await inject({chat:a});
    assert.equal(JSON.stringify(a),once);
    await inject({chat:b});
    assert.deepEqual(a.slice(0,3),[make('')[0],{role:'assistant',content:'story'},make('')[2]]);
    assert.deepEqual(a.slice(0,3),b.slice(0,3));
    assert.equal(a[3].content.split('\n- red hair')[0],b[3].content.split('\n- blue hair')[0]);
    assert.ok(a[3].content.startsWith(KREA_DIRECTIVE_MARKER));
    assert.match(a[3].content,/red hair 2[\s\S]*red hair 3[\s\S]*red hair 4/);
    assert.doesNotMatch(a[3].content,/red hair 1|Sunlight/);
    for(const mode of ['quiet','continue','impersonate']){
        trackGenerationType(mode);
        const chat=make('red'); await inject({chat});
        assert.equal(chat.length,4); assert.equal(chat[1].content,'story');
    }
    trackGenerationType('normal');
});
test('normal turns keep earlier history stable and dry runs do not mutate',async()=>{
    const first=[{role:'system',content:'prefix'},{role:'user',content:'first'}];
    const second=[...structuredClone(first),{role:'assistant',content:'story'},{role:'user',content:'second'}];
    const snapshot=structuredClone(second);
    await inject({chat:second,dryRun:true});
    assert.deepEqual(second,snapshot);
    await inject({chat:first});
    await inject({chat:second});
    assert.deepEqual(first.slice(0,2),second.slice(0,2));
    assert.deepEqual(second.slice(0,4),snapshot);
});
test('ignore unrelated attributes and reasoning',()=>{
    assert.equal(parse('<img data-prompt="x"><think><img prompt="y"></think>').length,0);
    assert.equal(parse('<img title="some prompt=demo">').length,0);
    assert.deepEqual(parse('<img width="896" prompt="a view" height="1152">').map(m=>[m.width,m.height]),[[896,1152]]);
    assert.equal(parse('<img data-prompt="x" prompt="z">')[0].prompt,'z');
});
test('scene and cast metadata stay outside the prompt',()=>{
    const [tag] = parse(`<img cast="Annie" prompt="Portrait of {K1}." scene="Ann's kitchen" width="896" height="1152">`);
    assert.deepEqual([tag.cast, tag.scene, tag.prompt, tag.width], ['Annie', "Ann's kitchen", 'Portrait of {K1}.', 896]);
    assert.equal(parse(`<img alt="scene='x'" prompt="a sign saying cast='y'">`)[0].cast, undefined);
});

test('locked profiles follow the request, outfits stay in the chat and cast aliases match exactly',()=>{
    const settings = {visualLibrary:{'char:a.png':{
        hero:{name:'Ann',aliases:'Annie, Аня',look:'a blonde woman',lock:true,outfits:[{id:'one',text:'red boots'}]},
        npcs:[{id:'bob',name:'Bob',look:'a tall man',lock:true}],
    }}};
    const ctx = {chat:[],characterId:0,characters:[{avatar:'a.png'}],chatMetadata:{}};
    assert.equal(visualPlan(settings,ctx),null);
    ctx.chatMetadata.krea_visual={enabled:true,worn:{'char:a.png':{id:'one',fixed:true}}};
    preparePlan(settings,ctx);
    settings.visualLibrary['char:a.png'].hero.look='changed';
    const plan = takePlan(settings,ctx);
    assert.equal(expandVisual('Portrait of {K1}',plan),'Portrait of a blonde woman, wearing red boots');
    assert.deepEqual(identifyCast({prompt:'{K3}',cast:'Аня'},plan),['Ann','Bob']);
    assert.deepEqual(identifyCast({prompt:'street',cast:'Annie2'},plan),[]);
    const other=visualPlan(settings,{...ctx,chatMetadata:{krea_visual:{enabled:true}}});
    assert.equal(expandVisual('{K1}',other),'changed');
    assert.doesNotMatch(other.instruction,/red boots/);
});

test('scene and gallery follow active swipes and variants only',()=>{
    const msg = (i,scene) => {
        const id='krea-img-'+i+'-0';
        return {mes:buildImgTag(id,{src:'file.png'}),extra:{krea_scenes:{[id]:scene},krea_history:{[id]:['a.png','b.png']}}};
    };
    const chat=[msg(1,'first'),msg(2,'second')];
    assert.equal(latestScene(chat), 'second');
    assert.equal(latestScene(chat,true),'first');
    assert.equal(frames(chat).length,4);
    chat[1].mes='another swipe';
    assert.equal(latestScene(chat),'first');
    assert.deepEqual(frames(chat).map(f=>f.path),['b.png','a.png']);
});

test('lore matches whole words in either language, pin overrides previous scene',()=>{
    const settings={visualLibrary:{'group:g':{lore:[{keys:'бар, bar',text:'old oak counter'}]}}};
    const ctx={groupId:'g',chatMetadata:{krea_visual:{enabled:true,pin:'night'}},chat:[{mes:'бархат barista'}]};
    assert.doesNotMatch(visualPlan(settings,ctx).instruction,/old oak/);
    ctx.chat.push({mes:'Это БАР.'});
    assert.match(visualPlan(settings,ctx).instruction,/old oak[\s\S]*night/);
});
test('visual memory changes only the illustration directive and respects chat opt-in',async()=>{
    const make = () => [{role:'system',content:'prefix'},{role:'user',content:'hello'}];
    globalThis.testContext = {chat:[],groupId:'g',chatMetadata:{krea_visual:{enabled:true,autoScene:true}}};
    s.visualLibrary = {'group:g':{npcs:[{name:'Kate',id:'n',lock:true,look:'silver braids'}]}};
    try {
        const messages = make();
        await inject({chat:messages});
        assert.deepEqual(messages.slice(0,2),make());
        assert.match(messages[2].content,/silver braids[\s\S]*cast=[\s\S]*scene=/);
        globalThis.testContext.chatMetadata = {};
        const other = make();
        await inject({chat:other});
        assert.doesNotMatch(other[2].content,/silver braids/);
    } finally {
        delete globalThis.testContext;
        delete s.visualLibrary;
    }
});
const { requestFill, mergeFill, requestOutfits } = await import('./src/visualFill.js');
test('outfit ideas target one profile, filter duplicates and leave wardrobe untouched',async()=>{
    const profile={id:'persona:u',name:'User',outfits:[{name:'Пальто',text:'red coat'}]};
    const ctx={chat:[{mes:'<think>secret</think>rain'}],powerUserSettings:{persona_description:'artist'},
        characters:[{description:'other person'}],characterId:0,
        generateRaw: async ({systemPrompt,prompt})=>{
            const chat=[{role:'system',content:systemPrompt},{role:'user',content:prompt}];
            await inject({chat});
            assert.equal(chat.length,2);
            assert.equal(JSON.parse(prompt).wish,'осень');
            assert.match(prompt,/artist/);
            assert.doesNotMatch(prompt,/secret|other person/);
            return JSON.stringify({outfits:[null,{name:'Дубль',text:'RED COAT'},
                {name:'Лён',text:'wearing a linen suit',id:'bad'},
                {name:'Лён',text:'a jacket'},...Array.from({length:6},(_,i)=>({name:'set'+i,text:'shirt'+i}))]});
        }};
    const result=await requestOutfits(ctx,profile,{wish:'осень'});
    assert.equal(result.length,4);
    assert.deepEqual(result[0],{name:'Лён',text:'a linen suit'});
    assert.equal(profile.outfits.length,1);
    ctx.generateRaw=async()=> 'invalid';
    await assert.rejects(requestOutfits(ctx,profile,{}),/список нарядов/);
});
test('AI extraction bypasses illustration injection and excludes private reasoning and images',async()=>{
    const ctx = {chat:Array.from({length:15},(_,i)=>({mes:'turn '+i+'<think>secret</think><img src="pic.png">'})),
        generateRaw: async ({systemPrompt,prompt}) => {
            const chat = [{role:'system',content:systemPrompt},{role:'user',content:prompt}];
            await inject({chat});
            assert.equal(chat.length,2);
            assert.equal(JSON.parse(prompt).recent.length,12);
            assert.doesNotMatch(prompt,/secret|pic.png/);
            return '<think>{}</think>\n```json\n{"people":[],"scene":"night"}\n```';
        }};
    assert.equal((await requestFill(ctx,[],null)).scene,'night');
    ctx.generateRaw = async () => 'oops';
    await assert.rejects(requestFill(ctx,[],null),/JSON/);
});
test('AI draft protects edits, applies only the target and deduplicates NPCs and lore',()=>{
    const hero = {name:'Ann',id:'a',look:'manual',lock:true};
    const user = {name:'Me',id:'u'};
    const draft = {people:[hero,user],state:{worn:{}},book:{npcs:[],lore:[]}};
    const data = {people:[
        {index:0,name:'Ann',look:'new',aliases:['Annie'],outfit:{name:'Coat',text:'red coat'}},
        {index:1,name:'Me',look:'black hair'},
        {index:-1,name:'Max',look:'brown hair',disabled:true}],
        scene:'early morning',lore:[{keys:'bar, café',text:'blue doors'}]};
    const id = () => 'mock';
    mergeFill(draft,data,hero,id);
    assert.equal(hero.look,'manual');
    assert.equal(hero.aliases,'Annie');
    assert.equal(user.look,undefined);
    assert.equal(draft.state.initialScene,undefined);
    assert.equal(draft.people.length,2);
    mergeFill(draft,data,null,id);
    assert.deepEqual(mergeFill(draft,data,null,id),[]);
    assert.equal(draft.book.lore.length,1);
    assert.equal(hero.outfits.length,1);
    assert.equal(draft.book.npcs.length,1);
    assert.equal(draft.book.npcs[0].disabled,undefined);
    assert.equal(draft.state.initialScene,'early morning');
});
test('manual mode skips automatic dispatch',()=>{
    s.triggerMode='manual';
    globalThis.blockContext=true;
    try { handleIncomingMessage(0); } finally { globalThis.blockContext=false; }
    s.triggerMode='always';
});
test('stop targets only the requested job',async t=>{
    const calls=[];
    let active='other';
    t.mock.method(globalThis,'fetch',async(url,opts)=>{
        if(opts.method==='POST')calls.push(JSON.parse(opts.body));
        return Response.json({queue_running:[[0,active]]});
    });
    await cancelComfyJob(s.comfyUrl,'ours');
    assert.deepEqual(calls,[{delete:['ours']}]);
    active='ours'; await cancelComfyJob(s.comfyUrl,'ours');
    assert.deepEqual(calls.slice(1),[{delete:['ours']},{prompt_id:'ours'}]);
});
test('only Clio Pony 2.5D Realism drops its heading in either order', async t=>{
    const lib=await import('./src/styleLibrary.js');
    const clio=JSON.parse(readFileSync(new URL('./src/styles.json',import.meta.url)));
    const pack=JSON.parse(readFileSync(new URL('./src/animeVnStyles.json',import.meta.url)));
    lib.setClioStyles(clio);
    lib.setPackStyles(pack);
    t.after(()=>{lib.setClioStyles([]);lib.setPackStyles([]);});
    const subject='A phone by a lamp.';
    for (const styleLast of [true,false]) {
        for (const {name,prompt} of clio) {
            const text=lib.formatFullPromptWithStyle(subject,name,{styleLast});
            assert.ok(text.includes(prompt.replace(/\s+/g,' ').trim().replace(/\.$/,'')),name);
            assert.equal(text.includes('Style: '+name+':'),name!=='Pony 2.5D Realism',name);
            assert.equal(lib.clioNodeStyle(name),name);
        }
        for (const {name,prompt} of pack) {
            const text=lib.applyStyleToPrompt(subject,{clioStyle:'pack:'+name},{styleLast});
            assert.ok(text.includes(prompt.replace(/\s+/g,' ').trim().replace(/\.$/,'')),name);
            assert.ok(text.includes('Style: '+name+':'),name);
        }
        const pony='Pony 2.5D Realism';
        assert.doesNotMatch(lib.formatFullPromptWithStyle(subject,pony,{styleLast}),/Pony/i);
        assert.doesNotMatch(build({...s,clioStyle:pony,promptFormat:styleLast?'h3':'prose'}),/Pony 2\.5D Realism/);
        assert.match(lib.applyStyleToPrompt(subject,{clioStyle:'atlas:Missing'},{styleLast}),/Style: Missing:/);
        assert.equal(lib.applyStyleToPrompt(subject,{clioStyle:''},{styleLast}),subject);
    }
});
test('Atlas retains its preset names, descriptions and modifiers', async t=>{
    const lib=await import('./src/styleLibrary.js?atlasTest');
    t.mock.method(globalThis,'fetch',async()=>Response.json({rows:[
        {n:'Pony',short:'Pony: pastel colors.',long:'Pony: detailed pastel colors.'},
        {n:'Sun',m:true,c:'Lighting',short:'Sun: warm light.'}
    ]}));
    await lib.loadAtlas('http://localhost:8000');
    const opts={clioStyle:'atlas:Pony',styleMods:{Lighting:'Sun'}};
    assert.equal(lib.applyStyleToPrompt('A phone.',opts),'Style: Pony: pastel colors. warm light. Subject: A phone.');
    assert.equal(lib.applyStyleToPrompt('A phone.',{...opts,atlasTextVersion:'long'},{styleLast:true}),'A phone. Style: Pony: detailed pastel colors. warm light.');
});
test('Clio always receives its lookup key and omits only the Pony 2.5D heading',async t=>{
    const {executeComfyWorkflow}=await import('./src/comfy.js');
    let injected,graph;
    t.mock.method(globalThis,'fetch',async(url,opts)=>{
        if(url.endsWith('/workflow'))return Response.json(injected
            ? {1:{class_type:'CLIPTextEncode',inputs:{text:'%prompt%'}}}
            : {1:{class_type:'ClioStyle',inputs:{style:'%style%',prompt:'%prompt%'}}});
        if(url.endsWith('/prompt')) graph=JSON.parse(opts.body).prompt;
        throw Error('captured');
    });
    for (injected of [true,false]) for (const promptFormat of ['prose','h3'])
    for (const clioStyle of ['Pony 2.5D Realism','Gravity Falls','Pony Express']) {
        graph=null;
        await assert.rejects(executeComfyWorkflow({settings:{...s,promptFormat,clioStyle},promptText:'A phone.'}),/captured/);
        const node=Object.values(graph).find(n=>n.class_type==='ClioStyle');
        assert.equal(node.inputs.style,clioStyle);
        const heading=clioStyle==='Pony 2.5D Realism'?'':'{name}: ';
        assert.equal(node.inputs.template,promptFormat==='h3'
            ? '{prompt} Style: '+heading+'{style}' : 'Style: '+heading+'{style}. Subject: {prompt}');
    }
});
test('wardrobe preview isolates the style and seed, returns a blob and skips saving',async t=>{
    const {previewRequest} = await import('./src/wardrobePreview.js');
    const {executeComfyWorkflow} = await import('./src/comfy.js');
    const settings = {...s, customSeed:-1, clioStyle:'Watercolor', styleMods:{}};
    const profile = {look:'a woman with silver hair'};
    const outfit = {text:'a green coat'};
    const graphs=[];
    t.mock.method(globalThis,'setInterval',fn=>{queueMicrotask(fn);return 1;});
    t.mock.method(globalThis,'fetch',async (url,options)=>{
        if(url.endsWith('/workflow'))return Response.json({
            1:{class_type:'ClioStyle',inputs:{style:'%style%',prompt:'%prompt%'}},
            2:{class_type:'KSampler',inputs:{seed:'%seed%'}}
        });
        if(url.endsWith('/prompt')){graphs.push(JSON.parse(options.body).prompt);return Response.json({prompt_id:'abc'});}
        if(url.endsWith('/history/abc'))return Response.json({abc:{outputs:{1:{images:[{filename:'preview.png'}]}}}});
        if(url.includes('/view?filename=preview.png'))return new Response('preview');
        throw Error(url);
    });
    for (const styled of [true,false]) {
        const request=previewRequest(settings,profile,outfit,styled,123);
        const result=await executeComfyWorkflow(request);
        assert.equal(await result.blob.text(),'preview');
        assert.equal(result.savedPath,undefined);
    }
    assert.deepEqual(graphs.map(g=>g[1].inputs.style),['Watercolor','✨ none']);
    assert.equal(graphs[0][1].inputs.template,'Style: {name}: {style}. Subject: {prompt}');
    assert.deepEqual(graphs.map(g=>g[2].inputs.seed),[123,123]);
    assert.match(graphs[0][1].inputs.prompt,/silver hair, wearing a green coat/);
    assert.equal(settings.customSeed,-1);
    assert.equal(settings.clioStyle,'Watercolor');
    settings.styleMods.Mood='Calm';
    assert.deepEqual(previewRequest(settings,profile,outfit,false,123).settings.styleMods,{});
    assert.equal(settings.styleMods.Mood,'Calm');
    assert.throws(()=>previewRequest(settings,{},outfit,false,123),/внешность/);
});
test('wardrobe deletion is scoped to registered try-ons and retains history on failure',async t=>{
    const {wardrobeHistory,deleteWardrobeShot} = await import('./src/wardrobeStore.js');
    const shot = {owner:'hero',profileId:'a',url:'/user/images/Krea_Wardrobe/tryon_'+'a'.repeat(32)+'.png'};
    const other = {owner:'other',profileId:'b',url:shot.url.replace('aaaa','bbbb')};
    const chat = {...shot,url:'/user/images/hero/chat.png'};
    s.wardrobeShots=[shot,other,chat];
    let status=500;
    const calls=[];
    t.mock.method(globalThis,'fetch',async(url,opts)=>{
        calls.push([url,JSON.parse(opts.body).path]);
        return new Response(null,{status});
    });
    try {
        assert.deepEqual(wardrobeHistory('hero','a'),[shot]);
        await assert.rejects(deleteWardrobeShot(chat));
        await assert.rejects(deleteWardrobeShot({...shot}));
        assert.equal(calls.length,0);
        await assert.rejects(deleteWardrobeShot(shot),/500/);
        assert.deepEqual(wardrobeHistory('hero','a'),[shot]);
        status=200;
        await deleteWardrobeShot(shot);
        assert.deepEqual(s.wardrobeShots,[other,chat]);
        assert.deepEqual(calls[1],['/api/images/delete',shot.url]);
    } finally { delete s.wardrobeShots; }
});
test('retry a download without another render',async t=>{
    let submits=0, views=0;
    globalThis.FileReader=class { readAsDataURL(){this.result='data:image/png;base64,QQ==';this.onloadend();} };
    t.mock.method(globalThis,'setInterval',fn=>{queueMicrotask(fn);return 1;});
    t.mock.method(globalThis,'setTimeout',fn=>{queueMicrotask(fn);return 1;});
    t.mock.method(globalThis,'fetch',async url=>{
        if(url.endsWith('/workflow'))return Response.json({1:{class_type:'CLIPTextEncode',inputs:{text:'%prompt%'}}});
        if(url.endsWith('/prompt')){submits++;return Response.json({prompt_id:'abc'});}
        if(url.endsWith('/history/abc'))return Response.json({abc:{outputs:{1:{images:[{filename:'same.png'}]}}}});
        if(url.includes('/view?filename=same.png'))return new Response('A',{status:++views===1?503:200});
        throw Error(url);
    });
    const result=await renderWithRetry({settings:s,promptText:'A wide shot.',signal:new AbortController().signal});
    assert.equal(result.savedPath,'/saved.png');
    assert.deepEqual([submits,views],[1,2]);
});

