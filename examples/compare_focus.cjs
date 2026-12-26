"use strict";
// Reproduce the offline comparison example with the same code as the editor.
// Only a copy of the bundled prescription is defocused.
const fs = require("node:fs"), path = require("node:path");
const D = require("../editor/design"), A = require("../editor/analysis"), UI = require("../editor/analysis_ui");
const source = require("./open_objective_na047.optics.json");
const output = path.resolve(__dirname,"../build");
const band = 1196, frequency = 400;
const baseline = structuredClone(source);
baseline.components.at(-2).d += .003;
const ref = D.analyze(baseline);
const best = D.optimize(structuredClone(baseline),"focus");
const a = D.analyze(best.design), compare = A.createComparator();
const items = a.fieldDefs.flatMap((_,f)=>a.wavelengths.list.map((_,w)=>
  A.mtfCase(compare,a,ref,"mtf",f,w,band)));
const bad = items.find(it=>it.issue || it.data.warnings.length);
if (bad) throw Error(bad.issue || bad.data.warnings.join(" "));
const {components} = D.snapshotDesign(source);
const objective = components.find(c => c.kind === "REAL_OBJECTIVE");
const windowPlate = components.find(c => c.kind === "WINDOW");
const edge = a.fieldDefs.at(-1);
const curve = items.find(it=>it.field.x===edge.x && it.field.y===edge.y && it.nm===a.wavelengths.primaryNm).data;
const index = UI.nearestSample(curve,frequency);
const coord = curve.rows[index][0];
const svg = ['<svg xmlns="http://www.w3.org/2000/svg" width="900" height="955" viewBox="0 0 900 955" font-family="Arial, Microsoft YaHei, sans-serif" font-size="13" fill="#233852">',
  '<rect width="900" height="955" fill="#eff3f8"/>','<rect width="900" height="83" fill="#193b64"/>'];
function text(x,y,s,size=13,ink="#233852",anchor="start",weight=400) {
  svg.push('<text x="'+x+'" y="'+y+'" font-size="'+size+'" text-anchor="'+anchor+
    '" font-weight="'+weight+'" fill="'+ink+'">'+s+'</text>');
}
text(24,34,"高 NA 原子物镜 · 自动对焦前后",23,"white","start",600);
text(875,33,"WIN   "+baseline.components.at(-2).d.toFixed(6)+" → "+best.design.components.at(-2).d.toFixed(6)+" mm",16,"#e8f4ff","end");
text(25,63,"NA "+objective.na+"　 ·　焦距 "+objective.f.toFixed(1)+" mm　 ·　"+windowPlate.t+" mm 石英窗　 ·　基准为原示例像面后移 3 µm　 ·　当前为自动对焦结果",14,"#d9e9ff");
for(const [i,delta] of [false,true].entries()) {
  svg.push('<rect x="20" y="'+(97+260*i)+'" width="860" height="249" fill="white" stroke="#c6d2df"/>',
    UI.plot(curve,850,delta).replace("<svg ",'<svg x="25" y="'+(101+260*i)+'" '));
}
svg.push('<rect x="20" y="617" width="860" height="290" fill="white" stroke="#c6d2df"/>');
text(36,646,"各视场和波长的 MTF",17,"#16375e","start",600);
text(864,645,coord+" lp/mm    ·    Δ = 当前 − 基准",14,"#41546a","end");
const cols=[52,170,330,430,530,650,750,850];
svg.push('<rect x="36" y="661" width="828" height="31" fill="#e1e9f4"/>');
["视场","波长","基准 T","当前 T","Δ T","基准 S","当前 S","Δ S"].forEach((k,i)=>
  text(cols[i],682,k,13,"#254161",i===0?"start":"end",600));
items.forEach((it,i)=>{
  const y = 713+32*i;
  if (i%2) svg.push('<rect x="36" y="'+(y-21)+'" width="828" height="32" fill="#f3f6fa"/>');
  text(cols[0],y,it.field.y+"°");
  text(cols[1],y,it.nm+" nm",13,"#233852","end");
  A.mtfRow(it,index).forEach((v,j)=>{
    const change=j%3===2;
    text(cols[j+2],y,(change && v>0 ? "+" : "")+v.toFixed(5),13,
      change ? (v<0?"#9b273b":"#07583e") : "#233852","end",change?600:400);
  });
});
text(25,935,"单色标量模型 · 高斯切趾 · 数值模拟，未计高 NA 偏振耦合。表中差值只代表所列频率。",13,"#445970");
svg.push("</svg>");
fs.mkdirSync(output,{recursive:true});
fs.writeFileSync(path.join(output,"P12-调焦对比.svg"),svg.join("\n"));
fs.writeFileSync(path.join(output,"P12-全场对比.csv"),"\ufeff"+A.mtfTableCsv(items,index));
