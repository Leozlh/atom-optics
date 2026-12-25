"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const modules=require("../editor/modules.js");
const optics=require("../editor/optics.js");
const all=Object.keys(modules.names);
const subset=mask=>all.filter((_,i)=>mask&(1<<i));
const roles={trap:["trap"],move:["move"],raman:["address","global"],rydberg:["blue","ir"],read:["read"]};
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];

test("all 31 selections form connected paths with the right shared ports in both layouts",()=>{
  for(let mask=1;mask<32;mask++)for(const layout of ["folded","linear"]){
    const chosen=subset(mask),has=id=>chosen.includes(id);
    const j=modules.generate({modules:chosen,layout});
    const {nodes,edges,warnings,maps}=optics.parse(j.source);
    assert.deepEqual(warnings,[]);
    assert.deepEqual([...new Set(edges.map(e=>e.role))],chosen.flatMap(k=>roles[k]));
    assert.equal(nodes.filter(n=>n.type==="ATOMS").length,1);
    assert.equal(nodes.filter(n=>n.type==="OL").length,mask===8?0:1);
    const path=role=>edges.filter(e=>e.role===role);
    for(const role of chosen.flatMap(k=>roles[k])){
      const lines=path(role);
      assert.equal(lines[0].a.type,role==="read"?"ATOMS":"LASER");
      assert.equal(lines.at(-1).b.type,role==="read"?"SCMOS":"ATOMS");
      for(let i=1;i<lines.length;i++){
        const a=lines[i-1],b=lines[i];
        assert.equal(a.b,b.a);
        if(dot(a.d,b.d)<.999){
          assert.ok(["SLM","PBS","BS","M","DM"].includes(a.b.type),a.b.id);
          assert.ok(Math.abs(dot(a.d,b.d))<1e-9);
        }
      }
    }
    // Reject a branch that cuts through an unrelated optic.
    for(const e of edges)for(const n of nodes){
      if(n===e.a||n===e.b)continue;
      const r=n.pos.map((x,i)=>x-e.a.pos[i]);
      const t=dot(r,e.d);
      if(t>1e-8 && t+1e-8<Math.hypot(...e.b.pos.map((x,i)=>x-e.a.pos[i])))
        assert.ok(Math.abs(r[0]*e.d[1]-r[1]*e.d[0])>1,mask+" "+layout+" "+n.id);
    }
    if(has("read")){
      const ids=path("read").map(e=>e.b.id);
      const drive=has("trap")||has("move")||has("raman");
      assert.deepEqual(ids,["OL",...(drive?["DM1"]:[]),"Filter","TL","sCMOS"]);
    }
    if(has("rydberg"))assert.ok(Math.abs(1+dot(path("blue").at(-1).d,path("ir").at(-1).d))<1e-9);
    if(has("raman")){
      assert.deepEqual(path("address").slice(0,2).map(e=>e.a.id),["Laser3","EOM"]);
      assert.deepEqual(path("global").slice(0,2).map(e=>e.a.id),["Laser3","EOM"]);
      assert.equal(maps.find(m=>m.title==="Local").selected,2);
    }
    if(has("move"))assert.equal(maps[0].occupied,maps[1].occupied);
    assert.equal(nodes.some(n=>n.id==="PBS"),has("trap")&&has("move"));
    assert.equal(nodes.some(n=>n.id==="DM2"),has("raman")&&(has("trap")||has("move")));
    assert.equal(nodes.some(n=>n.id==="DM3"),has("raman")&&has("rydberg"));
  }
});

test("automatic placement meets the 6.2 pt floor at all eight supported widths",()=>{
  for(let mask=1;mask<32;mask++)for(const top of [true,false]){
    const widths=process.env.OPTICS_FULL_MATRIX?[84,86,89,120,173,178,180,183]:[89,180];
    for(const width of widths){
      const j=modules.generate({modules:subset(mask)},{width,top});
      const s=optics.render(j.source,{...j.options,audit:true});
      const context=mask+" "+width+" "+top;
      assert.deepEqual(s.warnings,[],context);
      assert.ok(s.texts.every(t=>t.size*width*72/25.4/s.view[2]>=6.2),context);
      assert.ok(s.audit.overlap<.05,context+" overlap "+s.audit.overlap);
      assert.doesNotMatch(s.svg,/NaN|undefined|Infinity/);
    }
  }
});

test("seven channels remain individually exportable with stable component positions",()=>{
  const j=modules.generate({modules:all,trapNm:813});
  const s=optics.render(j.source,j.options);
  assert.equal(s.channels.length,7);
  assert.deepEqual(s.channels.slice(0,2).map(c=>c.id),["trap-813","move-813"]);
  const nodes=svg=>[...svg.matchAll(/data-node="([^"]+)"/g)].map(m=>m[1]);
  for(const item of s.channels){
    const part=optics.render(j.source,{...j.options,channel:item.id,dim:true});
    assert.deepEqual(nodes(part.svg),nodes(s.svg));
    assert.deepEqual(part.warnings,[]);
    assert.ok(part.svg.includes(item.title));
    assert.ok(part.segments<s.segments);
  }
});

test("new recipes are order-independent and preserve compatible user site grids",()=>{
  const a=modules.generate({modules:all}),b=modules.generate({modules:all.slice().reverse()});
  assert.deepEqual(a,b);
  const m=optics.parse(a.source).maps[2];
  const edited=optics.atoms.cycleSite(a.source,m,0,1);
  const next=modules.generate({modules:["raman","read"]});
  const carried=modules.carrySites(next,edited);
  assert.equal(carried.kept,1);
  assert.deepEqual(carried.removed,["Loaded","Rearranged"]);
  assert.equal(optics.parse(carried.job.source).maps[0].rows[0],".o....");
  assert.equal(optics.parse(next.source).maps[0].rows[0],"......");
  for(const modulesList of [[],["bad"],["move","move"]])assert.throws(()=>modules.generate({modules:modulesList}));
  assert.throws(()=>modules.generate({modules:all,trapNm:780}));
  assert.throws(()=>modules.generate({modules:all,layout:"invalid"}));
});
