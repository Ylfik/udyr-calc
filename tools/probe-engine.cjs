/* Que sait exactement le moteur de la page ? Avant d'écrire un score, on
   regarde ce qu'il rend : les statistiques totales, ce qu'une séquence
   produit, et si le vol de vie et l'omnivol y sont déjà comptés. */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.dirname(__dirname);
const PORT = 8733;

const srv = http.createServer((req, res) => {
  const rel = (req.url || "/").split("?")[0];
  const file = path.join(ROOT, rel === "/" ? "index.html" : decodeURIComponent(rel));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end("non"); return;
  }
  res.writeHead(200, { "content-type":
    file.endsWith(".js") ? "text/javascript" :
    file.endsWith(".json") ? "application/json" : "text/html; charset=utf-8" });
  res.end(fs.readFileSync(file));
});

(async () => {
  await new Promise(r => srv.listen(PORT, "127.0.0.1", r));
  const dom = await JSDOM.fromURL(`http://127.0.0.1:${PORT}/#/udyr`, {
    runScripts: "dangerously", pretendToBeVisual: true, resources: "usable"
  });
  const w = dom.window;
  await new Promise(r => w.addEventListener("load", r, { once: true }));
  for (let i = 0; i < 60 && !w.eval("typeof CHAMP!=='undefined' && CHAMP && CHAMP.key==='udyr'"); i++)
    await new Promise(r => setTimeout(r, 250));

  console.log("=== clés de tot ===");
  console.log(w.eval(`(() => {
    const b = mk("x"); b.level = 18; b.q = 6; b.w = 6; b.e = 6; b.r = 3;
    b.items[0] = {name:"DEATH'S DANCE", cond:true};
    b.items[1] = {name:"STERAK'S GAGE", cond:true};
    const r = computeBuild(b, state.target);
    return Object.keys(r.tot).join(" ");
  })()`));

  console.log("\\n=== ce que rend computeBuild (hors tot) ===");
  console.log(w.eval(`(() => {
    const b = mk("x"); b.level = 18; b.q = 6; b.w = 6; b.e = 6; b.r = 3;
    const r = computeBuild(b, state.target);
    return Object.keys(r).filter(k => k !== "tot").join(" ");
  })()`));

  console.log("\\n=== une séquence : ce qu'elle rend ===");
  console.log(w.eval(`(() => {
    myCombos = [{name:"t", steps:["cqAwk","aaAwk","aa","cr","crAwk"]}];
    const b = mk("x"); b.level = 18; b.q = 6; b.w = 6; b.e = 6; b.r = 3;
    b.items[0] = {name:"DEATH'S DANCE", cond:true};
    const r = computeBuild(b, state.target);
    const c = r.D.combo["my:t"];
    return JSON.stringify(c, (k,v) => typeof v === "number" ? Math.round(v*100)/100 : v);
  })()`));

  console.log("\\n=== vol de vie / omnivol pris en compte ? ===");
  console.log(w.eval(`(() => {
    const faire = noms => {
      const b = mk("x"); b.level = 18; b.q = 6; b.w = 6; b.e = 6; b.r = 3;
      noms.forEach((n,i) => b.items[i] = {name:n, cond:true});
      const r = computeBuild(b, state.target);
      const c = r.D.combo["my:t"] || {};
      return {ls:r.tot.ls, ov:r.tot.ov, hs:r.tot.hs, heal:Math.round(c.heal||0),
              dmg:Math.round(c.dmg||0), ar:Math.round(r.tot.ar), mr:Math.round(r.tot.mr),
              ah:Math.round(r.tot.ah), crit:Math.round(r.tot.crit)};
    };
    return JSON.stringify({
      nu:      faire([]),
      bt:      faire(["BLOODTHIRSTER"]),
      dd:      faire(["DEATH'S DANCE"]),
      ravenous:faire(["RAVENOUS HYDRA"])
    }, null, 1);
  })()`));

  /* combien coûte une évaluation : cela décide de la taille des recherches */
  console.log("\\n=== vitesse ===");
  console.log(w.eval(`(() => {
    const b = mk("x"); b.level = 18; b.q = 6; b.w = 6; b.e = 6; b.r = 3;
    b.items[0] = {name:"DEATH'S DANCE", cond:true};
    const t0 = Date.now();
    for(let i = 0; i < 2000; i++) computeBuild(b, state.target);
    return (Date.now()-t0)/2000 + " ms par évaluation, " + ITEMS.length + " objets au catalogue";
  })()`));

  srv.close(); w.close(); process.exit(0);
})().catch(e => { console.error(e); srv.close(); process.exit(1); });
