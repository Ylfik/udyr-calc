/* Faire tourner l'optimiseur du site hors navigateur, pour sortir des
 * builds Udyr précis.
 *
 * On ne réimplémente rien : la page est chargée telle quelle dans jsdom et
 * c'est son propre moteur — computeBuild, optBuild, optExhaustive — qui
 * travaille. Un optimiseur réécrit à côté donnerait d'autres chiffres que
 * le site, et c'est justement ce qu'il ne faut pas.
 *
 *   node tools/udyr-builds.cjs
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.dirname(__dirname);
const PORT = 8732;

/* niveau 18, cible au niveau 18 */
const CIBLES = {
  squishy: { hp: 2100, ar: 95,  mr: 55  },
  bruiser: { hp: 3300, ar: 165, mr: 110 },
  tank:    { hp: 4300, ar: 250, mr: 190 }
};

/* Les séquences mesurées. Udyr n'a pas de combo livré avec le module :
   sur le site ce sont les vôtres. Celles-ci sont écrites ici, lisibles,
   pour qu'on puisse les discuter plutôt que les deviner. */
const COMBOS = [
  { name: "Burst R→Q", steps: ["crAwk", "aaAwk", "cqAwk", "aa", "aaAwk"] },
  { name: "Duel long", steps: ["cqAwk", "aaAwk", "aa", "cqAwk", "aaAwk", "aa", "cqAwk", "aaAwk"] }
];

/* optExhaustive rend une promesse et avance par tranches de 40 ms : on la
   laisse finir dans la page, puis on vient chercher le résultat. optBuild,
   lui, n'impose pas les bottes — un build sans bottes n'est pas un build. */
async function lance(w, goal, slots, comboName) {
  w.eval(`
    globalThis.__fini = null;
    optExhaustive(__base, ${JSON.stringify(goal)}, ${JSON.stringify(slots)}, 0, 14)
      .then(({build:b, tried, total}) => {
        const r = computeBuild(b, state.target);
        const c = (r.D.combo[${JSON.stringify("my:" + comboName)}]) || {};
        globalThis.__fini = JSON.stringify({
          items: b.items.map(x => x.name).filter(Boolean),
          essais: tried, total,
          gold: Math.round(r.gold),
          dmg: Math.round(c.dmg || 0),
          dps: Math.round(c.dps || 0),
          ehp: Math.round(2 / (1/r.ehpAr + 1/r.ehpMr)),
          ad: Math.round(r.tot.ad), ap: Math.round(r.tot.ap),
          hp: Math.round(r.tot.hp), as: Math.round(r.tot.as*100)/100
        });
      });
  `);
  for (let i = 0; i < 2400; i++) {
    const v = w.eval("globalThis.__fini");
    if (v) return v;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error("l'optimiseur n'a pas fini");
}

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

  /* le module du champion est chargé par une balise <script> ajoutée à la
     volée : on attend qu'il soit là plutôt que de deviner un délai */
  for (let i = 0; i < 60 && !w.eval("typeof CHAMP !== 'undefined' && CHAMP && CHAMP.key === 'udyr'"); i++)
    await new Promise(r => setTimeout(r, 250));
  if (!w.eval("typeof CHAMP !== 'undefined' && CHAMP && CHAMP.key === 'udyr'")) {
    console.log("Udyr ne s'est pas chargé"); srv.close(); w.close(); process.exit(1);
  }

  console.log("rangs max :", w.eval(`JSON.stringify({
    q: CHAMP.ranks && CHAMP.ranks.rankCap ? "cap" : "?",
    menu: (CHAMP.stepMenu||[]).map(m => m.id)
  })`));

  /* un Udyr niveau 18, sorts au maximum, sans runes : on compare des
     objets, et une page de runes identique partout ne changerait pas le
     classement tout en masquant d'où viennent les chiffres */
  w.eval(`
    globalThis.__base = mk("opt");
    __base.level = 18;
    __base.q = 6; __base.w = 6; __base.e = 6; __base.r = 3;
    state.builds[0] = __base;
    myCombos = ${JSON.stringify(COMBOS)};
  `);

  const resultats = [];
  for (const [nomCible, cible] of Object.entries(CIBLES)) {
    w.eval(`state.target = ${JSON.stringify(cible)};`);
    for (const combo of COMBOS) {
      w.eval(`optCombo = "my:${combo.name}";`);
      for (const goal of ["damage", "dps", "mix"]) {
        /* trois objets d'abord : c'est la décision qu'on prend vraiment en
           partie. Puis les six, en gardant ce noyau. */
        for (const slots of [[0, 1, 2], [0, 1, 2, 3, 4, 5]]) {
          const out = await lance(w, goal, slots, combo.name);
          resultats.push({
            cible: nomCible, combo: combo.name, goal,
            taille: slots.length, ...JSON.parse(out)
          });
          process.stdout.write(".");
        }
      }
    }
  }
  console.log();
  fs.writeFileSync("/tmp/udyr-builds.json", JSON.stringify(resultats, null, 1));

  for (const r of resultats) {
    console.log(`\n--- ${r.cible} · ${r.combo} · ${r.goal} · ${r.taille} objets`
      + `   (${r.essais}/${r.total} combinaisons)`);
    console.log("    " + r.items.join(" · "));
    console.log(`    ${r.gold} or · combo ${r.dmg} · dps ${r.dps} · PV eff ${r.ehp}`
      + ` · AD ${r.ad} AP ${r.ap} PV ${r.hp} AS ${r.as}`);
  }

  srv.close(); w.close();
  process.exit(0);
})().catch(e => { console.error(e); srv.close(); process.exit(1); });
