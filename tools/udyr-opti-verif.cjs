/* Contre-epreuve : la piece de soin vaut-elle sa place ?
 *
 * On la retire du build et on essaie les 124 autres objets a sa place.
 * Si un objet sans soin fait aussi bien, le vol de vie etait decoratif.
 *
 *   node tools/udyr-opti-verif.cjs
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.dirname(__dirname);
const PORT = 8738;
const A = JSON.parse(fs.readFileSync("/tmp/udyr-opti.json", "utf8"));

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

  const { MOTEUR } = require("./udyr-opti.cjs");
  w.eval(`excluded.clear();
    state.target = {hp:${A.ADV.hp}, ar:${A.ADV.ar}, mr:${A.ADV.mr}};
    myCombos = ${JSON.stringify(Object.entries(A.SEQ).map(([k, s]) => ({ name: k, steps: s })))};`);
  w.eval(MOTEUR);

  const cas = [
    { id: "omnivol",    piece: /RAVENOUS|HUNGER|BLOODTHIRSTER|HYDRA/ },
    { id: "bruiser-ad", piece: /HUNGER|RAVENOUS|BLOODTHIRSTER|GUNBLADE/ }
  ];

  for (const c of cas) {
    const b = A.sorties.find(s => s.id === c.id);
    const noms = b.detail.noms;
    const piece = noms.find(n => c.piece.test(n));
    if (!piece) { console.log(`\n${c.id} : aucune pièce de soin identifiée`); continue; }
    const slot = noms.indexOf(piece);

    console.log(`\n${"=".repeat(70)}\n${b.titre} — on retire ${piece}`);
    const out = JSON.parse(w.eval(`JSON.stringify((() => {
      const base = ${JSON.stringify(noms)};
      const res = [];
      for (const it of ITEMS) {
        if (base.includes(it.n)) continue;
        const essai = base.slice(); essai[${slot}] = it.n;
        if (!legal(essai)) continue;
        const r = lire(essai, ${JSON.stringify(b.seq)}, ${JSON.stringify(b.voie)});
        res.push({n: it.n, dps: r.dps, marge: r.marge, gagne: r.gagne,
                  soin: r.ls + r.ov, score: (r.gagne ? 1e6 : 0) + r.dps});
      }
      res.sort((a, z) => z.score - a.score);
      const avec = lire(base, ${JSON.stringify(b.seq)}, ${JSON.stringify(b.voie)});
      return {avec: {dps: avec.dps, marge: avec.marge, gagne: avec.gagne}, top: res.slice(0, 6),
              meilleurSansSoin: res.find(x => x.soin === 0) || null};
    })())`));

    console.log(`  avec ${piece} : ${out.avec.dps} dps, ${out.avec.gagne ? "gagne avec " + Math.round(out.avec.marge*100) + "% de vie" : "perd"}`);
    console.log("  meilleurs remplaçants :");
    for (const r of out.top)
      console.log(`    ${r.n.padEnd(26)} ${String(r.dps).padStart(5)} dps · `
        + `${r.gagne ? "gagne " + Math.round(r.marge*100) + "%" : "PERD"}`
        + ` · vol de vie du build : ${r.soin}%`
        + `${r.soin >= 10 ? "" : "  <- sous le seuil de 10 %, ecarte"}`);
    const sousSeuil = out.top.filter(x => x.soin < 10);
    if (sousSeuil.length)
      console.log(`  (${sousSeuil.length} des six font tomber le vol de vie du build`
        + ` sous 10 %, d ou leur ecart par l optimiseur)`);
    const vraiSans = out.top.find(x => x.soin === 0);
    console.log(vraiSans
      ? `  sans aucun vol de vie : ${vraiSans.n} — ${vraiSans.dps} dps, `
        + (vraiSans.gagne ? `gagne ${Math.round(vraiSans.marge*100)}%` : "PERD le duel")
      : "  aucun remplacant ne laisse le build totalement sans vol de vie");
  }

  srv.close(); w.close(); process.exit(0);
})().catch(e => { console.error(e); srv.close(); process.exit(1); });
