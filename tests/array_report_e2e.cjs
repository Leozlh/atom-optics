"use strict";
// Run with make test-array-e2e. Missing reports or a lightweight bundle must fail this test.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync, spawn} = require("node:child_process");
const {createInterface} = require("node:readline");
const {chromium} = require("playwright");

const root = path.resolve(__dirname, "..");
const build = path.join(root, "build");
const out = path.join(build, "p29");
const python = process.env.OPTICS_PYTHON || (fs.existsSync(path.join(root, ".venv/bin/python")) ? ".venv/bin/python" : "python3");
const preset = "光镊 4f 中继 + 高 NA 物镜 + 真空窗";
const basePath = path.join(build, "冷原子阵列性能六联图.json");
const base = JSON.parse(fs.readFileSync(basePath));

async function download(page, selector, filename) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.click(selector)]);
  assert.equal(path.extname(file.suggestedFilename()), path.extname(filename));
  const target = path.join(out, filename);
  await file.saveAs(target);
  return fs.readFileSync(target, "utf8");
}

function expectedMap({array}) {
  const [nx, ny] = array.grid_shape;
  const grid = Array.from({length:ny}, () => Array(nx).fill("-"));
  for (const s of array.sites) {
    assert.ok(s.converged);
    grid[s.iy][s.ix] = s.strehl >= .80 ? "o" : s.strehl >= .65 ? "*" : ".";
  }
  return grid.map(row => row.join("")).join("/");
}

async function checkCalibration(page, report, name) {
  const csv = await download(page, "#dExportCalib", name+".csv");
  assert.ok(csv.startsWith("\ufeff"));
  const lines = csv.slice(1).trimEnd().split("\r\n");
  const columns = lines.shift().split(",");
  const {sites} = report.array;
  assert.equal(lines.length, sites.length);
  let compensated = 0;
  const near = (a,b) => assert.ok(Math.abs(a-b) <= .000050001, `${a} vs ${b} µm`);
  lines.forEach((line, i) => {
    const values = line.split(",");
    assert.equal(values.length, columns.length);
    assert.ok(values.every(v => v !== "" && Number.isFinite(Number(v))));
    const r = Object.fromEntries(columns.map((key,j) => [key, Number(values[j])]));
    const s = sites[i];
    assert.deepEqual([r.site_index,r.ix,r.iy], [i+1,s.ix,s.iy]);
    near(r.x_actual_um, s.real_um[0]);
    near(r.y_actual_um, s.real_um[1]);
    near(r.slm_precomp_dx_um, -s.pos_error_um[0]);
    near(r.slm_precomp_dy_um, -s.pos_error_um[1]);
    near(r.distortion_err_um, s.pos_error_r_um);
    if (r.slm_precomp_dx_um || r.slm_precomp_dy_um) compensated++;
  });
  assert.equal(compensated, sites.length-1);
  const reference = execFileSync(python, ["-c", [
    "import json, sys, optics_neutral_atom as na",
    "cal = na.build_slm_aod_calibration(json.load(sys.stdin))",
    "sys.stdout.buffer.write(na.format_slm_aod_calibration_csv(cal).encode())",
  ].join("\n")], {cwd:root, input:JSON.stringify(report.array), encoding:"utf8"});
  assert.equal(csv.slice(1), reference);
  console.log(`${name}  ${compensated}/${sites.length} nonzero offsets, Python CSV matches, max ${report.array.summary.max_position_error_um} µm`);
}

async function checkDrawing(page, report, name) {
  await page.click("#dSendToDraw");
  const rows = expectedMap(report);
  const passed = report.array.sites.filter(s => s.strehl >= .80).length;
  assert.ok((await page.inputValue("#source")).includes("@sites Array 5x5 | "+rows));
  assert.equal(await page.locator("#grid button:disabled").count(),25);
  assert.equal(await page.innerText("#mapFidelity"),"");
  assert.ok((await page.innerText("#mapStats")).includes(`Strehl ≥ 0.80 达标 ${passed}/25`));
  const svg = await download(page, "#svg", name+".svg");
  assert.ok(svg.includes(`Array 5x5   ${passed}/25 ≥0.80`));
  assert.doesNotMatch(svg, /selected|Vacancy|NaN|Infinity/);
  // Measure drawn circles and warning rings, excluding the legend. A correct caption alone is insufficient.
  const drawn = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, "image/svg+xml");
    const legend = [...doc.querySelectorAll("text")].find(t => t.textContent === "Strehl");
    const cutoff = Number(legend.getAttribute("y")) - Number(legend.getAttribute("font-size"));
    const centers = stroke => [...doc.querySelectorAll(`polygon[stroke="${stroke}"]`)].map(p => {
      const points = p.getAttribute("points").split(" ").map(pair => pair.split(",").map(Number));
      return [0,1].map(i => points.reduce((sum,xy) => sum+xy[i],0)/points.length);
    }).filter(([,y]) => y < cutoff);
    const dots = centers("#133c59"), rings = centers("#cc741d");
    const axis = i => [...new Set(dots.map(xy => xy[i].toFixed(2)))].sort((a,b) => a-b);
    const xs = axis(0), ys = axis(1);
    const grid = ys.map(() => xs.map(() => "-"));
    for (const [x,y] of dots) {
      const low = rings.some(([a,b]) => Math.hypot(x-a,y-b) < .002);
      grid[ys.indexOf(y.toFixed(2))][xs.indexOf(x.toFixed(2))] = low ? "*" : "o";
    }
    return {count:dots.length, rows:grid.map(row => row.join("")).join("/")};
  },svg);
  assert.deepEqual(drawn, {count:25,rows});
  console.log(`${name}  SVG ${drawn.rows}, ${passed}/25 pass`);
}

async function checkCleared(page) {
  assert.equal(await page.evaluate(() => window.__opticsDesignUI.getState().report),null);
  for (const id of ["dReport","dReportFocus","dExportCalib"]) assert.ok(await page.locator("#"+id).evaluate(n => n.hidden));
  assert.equal(await page.textContent("#dReportSummary"),"");
  assert.equal(await page.locator("#dSiteMap button").count(),0);
  assert.match(await page.textContent("#dPreviewInfo"),/视场 Strehl/);
}

async function checkOffline(page) {
  await page.context().setOffline(true);
  await page.setContent(fs.readFileSync(path.join(build,"光路绘图.html"),"utf8"));
  await page.click("#tabDesign");
  await page.selectOption("#dPaperWidth","180");
  await page.check("#dIncludeSites");
  await checkCleared(page);
  await page.click("#dLoadArray");
  const basePassed = base.array.sites.filter(s => s.strehl >= .80).length;
  assert.equal(await page.locator("#dSiteMap button").count(),25);
  assert.ok((await page.innerText("#dReportSummary")).includes(`${basePassed}/25`));
  assert.match(await page.textContent("#dPreviewInfo"),/阵列 5×5 .*min 0\.\d{3}/);
  await checkCalibration(page,base,"original");
  await checkDrawing(page,base,"original");
  await page.click("#mixOpen");
  await page.selectOption("#mixWidth","180");
  await page.check("#mixBindDesign");
  await page.click("#mixApply");
  assert.ok((await page.inputValue("#source")).includes("@sites SimArray | "+expectedMap(base)));
  assert.ok((await download(page,"#svg","modules.svg")).includes(`${basePassed}/25 ≥0.80`));

  // Switch back to design drawing, edit WIN gap -> report clears and schematic reverts to FieldMap.
  await page.click("#tabDesign");
  await page.click("#dSendToDraw");
  await page.click("#drawEditInDesign");
  const win = page.getByLabel("WIN 后间距 (mm)",{exact:true});
  await win.fill(String(Number(await win.inputValue())+.001));
  await win.press("Enter");
  await checkCleared(page);
  await page.click("#tabDraw");
  await page.click("#drawSyncDesign");
  assert.match(await page.inputValue("#source"),/@sites FieldMap/);
  assert.doesNotMatch(await page.inputValue("#source"),/@sites Array/);
  await page.click("#tabDesign");
  await page.click("#dLoadArray");
  await page.selectOption("#dPreset",preset);
  await checkCleared(page);
  await page.click("#dLoadArray");
  await page.fill("#dPower","2");
  await page.locator("#dPower").blur();
  await checkCleared(page);
  await page.click("#dUndo");
  await checkCleared(page);
  console.log("Offline report invalidation and bound-module synchronization passed");
}

async function checkLocalPreview(page,endpoint) {
  const draft=()=>page.evaluate(()=>window.__opticsDesignUI.getState().design);
  const preview=async()=>{
    const response=page.waitForResponse(endpoint,{timeout:90000});
    await page.click("#dBridgeOpt");
    const data=await (await response).json();
    assert.ok(data.ok,data.error);
    await page.waitForSelector("#dProposal[open]");
    assert.match(await page.textContent("#dPropMetrics"),/本机目标值/);
    assert.match(await page.textContent("#dPropChanges"),/WIN 后间距/);
    return data;
  };
  await page.setInputFiles("#dZmxFile",basePath);
  await page.waitForSelector("#dReport:visible");
  await page.click('#dResults [data-view="summary"]');
  const imported=await draft();
  await preview();
  await page.click("#dPropMtf");
  await page.waitForSelector("#dIQMatrix[open] #dIQRows tr");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#dIQMatrix",{state:"hidden"});
  await page.click("#dDiscard");
  assert.deepEqual(await draft(),imported);
  assert.ok(await page.evaluate(()=>!!window.__opticsDesignUI.getState().report));
  const win=page.getByLabel("WIN 后间距 (mm)",{exact:true});
  await win.fill(String(Number(await win.inputValue())+.004));
  await win.press("Enter");
  const original=await draft();
  const native=await preview();
  assert.deepEqual(await draft(),original);
  assert.equal(native.engine,"optiland");
  assert.ok(native.success && native.merit_after<native.merit_before);
  assert.ok(await page.isEnabled("#dApply"));
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.locator("#dProposal .d-tbl-wrap").evaluateAll(t=>t.every(el=>el.scrollWidth<=el.clientWidth)));
  await page.locator("#dProposal").screenshot({path:path.join(out,"preview-mobile.png")});
  await page.setViewportSize({width:1280,height:820});
  await page.locator("#dProposal").screenshot({path:path.join(out,"preview.png")});
  await page.click("#dApply");
  const expected=structuredClone(original);
  expected.components.at(-2).d=native.design.components.at(-2).d;
  assert.notEqual(expected.components.at(-2).d,original.components.at(-2).d);
  assert.deepEqual(await draft(),expected);
  await page.click("#dUndo");
  assert.deepEqual(await draft(),original);
  await page.click("#dRedo");
  assert.deepEqual(await draft(),expected);
  await page.click("#dUndo");
  // An unsuccessful solver can be compared but cannot modify the draft.
  await page.route(endpoint,route=>route.fulfill({json:{...native,success:false}}),{times:1});
  await preview();
  assert.ok(await page.isDisabled("#dApply"));
  assert.match(await page.textContent("#dPropStatus"),/未收敛/);
  await page.keyboard.press("Escape");
  assert.deepEqual(await draft(),original);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route(endpoint,async route=>{await gate;await route.continue();},{times:1});
  const request=page.waitForRequest(endpoint);
  await page.click("#dBridgeOpt");
  await request;
  assert.ok(await page.isDisabled("#dBridgeArray"));
  await page.selectOption("#dPreset",preset);
  const switched=await draft();
  release();
  await page.waitForSelector("#dBridgeOpt:enabled",{state:"attached",timeout:90000});
  assert.ok(await page.isHidden("#dProposal"));
  assert.deepEqual(await draft(),switched);
  await page.click('[data-group="optimize"]');
  await page.click("#dLock");
  assert.ok(await page.isDisabled("#dBridgeOpt"));
  console.log("Local TRF preview, MTF, cancel, apply, undo/redo, failed & stale response guards passed");
}

async function checkBridge(page) {
  const server = spawn(python, ["workbench_server.py","--port","0","--quiet"], {cwd:root,stdio:["ignore","pipe","inherit"]});
  try {
    const lines = createInterface({input:server.stdout});
    const {value} = await lines[Symbol.asyncIterator]().next();
    const url = value?.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
    assert.ok(url, "Could not start the loopback bridge");
    await page.goto(url);
    await page.click("#tabDesign");
    await page.setInputFiles("#dZmxFile",basePath);
    await page.waitForSelector("#dReport:visible");
    await page.check("#dIncludeSites");
    await page.click("#dSendToDraw");
    assert.ok((await page.inputValue("#source")).includes("@sites Array 5x5 | "+expectedMap(base)));
    await page.click("#tabDesign");
    await page.click('#dResults [data-view="summary"]');
    const endpoint = url+"api/optiland/array";
    const response = page.waitForResponse(endpoint,{timeout:90000});
    await page.click("#dBridgeArray");
    const report = await (await response).json();
    assert.deepEqual(report.array.grid_shape,[3,3]);
    await page.waitForSelector("#dExportCalib:visible");
    assert.match(await page.textContent("#dPreviewInfo"),/阵列 3×3/);
    await checkCalibration(page,report,"bridge");
    await page.click("#tabDraw");
    await page.click("#drawSyncDesign");
    assert.ok((await page.inputValue("#source")).includes("@sites Array 3x3 | "+expectedMap(report)));
    assert.ok(await page.isHidden("#drawSyncDesign"));
    await page.click("#tabDesign");
    // Pause a real second request until the user has switched prescriptions.
    await page.click('#dResults [data-view="summary"]');
    let resume;
    const gate = new Promise(resolve => {resume=resolve;});
    await page.route(endpoint, async route => {await gate; await route.continue();}, {times:1});
    const started = page.waitForRequest(endpoint);
    await page.click("#dBridgeArray");
    await started;
    await page.selectOption("#dPreset",preset);
    resume();
    await page.waitForSelector("#dBridgeArray:enabled",{state:"attached",timeout:90000});
    await checkCleared(page);
    console.log("Late Optiland response discarded after same-wavelength switch");
    await checkLocalPreview(page,url+"api/optiland/optimize");
  } finally {
    server.kill();
  }
}

async function main() {
  fs.mkdirSync(out,{recursive:true});
  const browser = await chromium.launch({channel:process.env.OPTICS_BROWSER||"chrome",headless:true});
  try {
    const errors = [];
    for (const run of [checkOffline,checkBridge]) {
      const page = await browser.newPage({acceptDownloads:true});
      page.setDefaultTimeout(10000);
      page.on("pageerror",e => errors.push(e.message));
      page.on("dialog",async d => {
        if (d.type() !== "confirm") errors.push(d.message());
        await d.accept();
      });
      await run(page);
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
