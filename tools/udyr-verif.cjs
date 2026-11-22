/* Contre-épreuves. Un optimiseur rend toujours un résultat ; ces trois
 * contrôles disent s il vaut quelque chose.
 *
 *   1. chaque build gagne-t-il dans SA categorie, et perd-il dans les
 *      autres ? Si un seul build gagnait partout, mes cinq objectifs ne
 *      mesureraient qu une seule chose.
 *   2. l adversaire de reference est-il un choix heureux ? On le fait
 *      taper de 600 a 1400 et on regarde si le classement bascule.
 *   3. l omnivol se paie-t-il ? On retire la piece de soin et on remet
 *      le meilleur objet a la place : si le build ne perd rien, le vol
 *      de vie etait decoratif.
 *
 *   node tools/udyr-verif.cjs
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.dirname(__dirname);
const PORT = 8735;
const ANALYSE = JSON.parse(fs.readFileSync("/tmp/udyr-analyse.json", "utf8"));

const OBJECTIFS = {
  "bruiser-ad":  { cle: "my:duel",    f: r => Math.pow(r.tenir, 0.6) * Math.pow(r.dps, 0.4) },
  "one-shot":    { cle: "my:burst",   f: r => r.dmg },
  "omnivol":     { cle: "my:duel",    f: r => Math.pow(r.tenir, 0.3) * Math.pow(r.dps, 0.7) },
  "ap-double-r": { cle: "my:doubleR", f: r => r.dmg },
  "bruiser-ap":  { cle: "my:duel",    f: r => Math.pow(r.tenir, 0.6) * Math.pow(r.dps, 0.4) }
};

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

  /* on réutilise le moteur de l'analyse, tel quel : deux harnais qui
     definissent chacun leur duel mesureraient deux duels differents */
  const { MOTEUR } = require("./udyr-analyse.cjs");
  w.eval(`excluded.clear();
    state.target = {hp:${ANALYSE.adversaire.hp}, ar:${ANALYSE.adversaire.ar}, mr:${ANALYSE.adversaire.mr}};
    myCombos = ${JSON.stringify(Object.entries(ANALYSE.sequences).map(([k, s]) => ({ name: k, steps: s })))};`);
  w.eval(MOTEUR);

  const lire = (noms, cle) => JSON.parse(w.eval(
    `JSON.stringify(lire(${JSON.stringify(noms)}, ${JSON.stringify(cle)}))`));
  const builds = Object.fromEntries(ANALYSE.sorties.map(s => [s.id, s.detail.noms]));

  /* ---- 1. chacun chez soi ---------------------------------------- */
  console.log("\n1. CHAQUE BUILD, NOTÉ PAR CHAQUE OBJECTIF");
  console.log("   (en % du meilleur de la colonne — 100 = c'est lui le meilleur)\n");
  const notes = {};
  for (const [idObj, obj] of Object.entries(OBJECTIFS)) {
    notes[idObj] = {};
    for (const [idB, noms] of Object.entries(builds))
      notes[idObj][idB] = obj.f(lire(noms, obj.cle));
  }
  const ids = Object.keys(builds);
  console.log("build".padEnd(14) + ids.map(i => i.slice(0, 11).padStart(12)).join(""));
  for (const idB of ids) {
    const ligne = ids.map(idObj => {
      const col = Object.values(notes[idObj]);
      const pct = notes[idObj][idB] / Math.max(...col) * 100;
      return (Math.round(pct) + "%").padStart(12);
    }).join("");
    console.log(idB.padEnd(14) + ligne);
  }
  console.log("\n   (une ligne = un build, une colonne = un objectif)");

  let diagonale = true;
  for (const idObj of ids) {
    const col = notes[idObj];
    const gagnant = Object.entries(col).sort((a, b) => b[1] - a[1])[0][0];
    const attendu = idObj;
    if (gagnant !== attendu) {
      diagonale = false;
      console.log(`   ⚠ l'objectif ${idObj} est mieux servi par le build ${gagnant}`);
    }
  }
  if (diagonale) console.log("   ✓ chaque build gagne sa propre catégorie, et aucune autre");

  /* ---- 2. l'adversaire est-il bien choisi ? ----------------------- */
  console.log("\n2. SI L'ADVERSAIRE TAPE PLUS FORT");
  for (const dps of [600, 900, 1400, 2000]) {
    w.eval(`ADV.dps = ${dps};`);
    const l = ["bruiser-ad", "omnivol", "bruiser-ap"].map(id => {
      const r = lire(builds[id], "my:duel");
      return `${id} ${Math.round(r.tenir)}s`;
    }).join(" · ");
    console.log(`   ${String(dps).padStart(4)} dps bruts : ${l}`);
  }
  w.eval(`ADV.dps = ${ANALYSE.adversaire.dps};`);

  /* ---- 3. l'omnivol se paie-t-il ? ------------------------------- */
  console.log("\n3. L'OMNIVOL VAUT-IL SA PLACE ?");
  const base = builds["omnivol"];
  const soin = base.find(n => /ENDLESS HUNGER|BLOODTHIRSTER|RAVENOUS|HUNGER/.test(n)) || base[3];
  const slot = base.indexOf(soin);
  const avant = lire(base, "my:duel");
  console.log(`   avec ${soin} : ${avant.dps} dps, tient ${avant.tenir}s`
    + ` → ${Math.round(avant.dps * avant.tenir).toLocaleString("fr-FR")} dégâts placés`);

  const remplacants = JSON.parse(w.eval(`JSON.stringify((() => {
    const out = [];
    for (const it of ITEMS) {
      if (${JSON.stringify(base)}.includes(it.n)) continue;
      const essai = ${JSON.stringify(base)}.slice(); essai[${slot}] = it.n;
      if (!legal(essai)) continue;
      const r = lire(essai, "my:duel");
      out.push({n: it.n, place: r.dps * r.tenir, dps: r.dps, tenir: r.tenir, ov: r.ov + r.ls});
    }
    out.sort((a, b) => b.place - a.place);
    return out.slice(0, 5);
  })())`));
  console.log("   les cinq meilleurs remplaçants de cette case :");
  for (const r of remplacants)
    console.log(`     ${r.n.padEnd(26)} ${Math.round(r.place).toLocaleString("fr-FR").padStart(9)} dégâts placés`
      + ` (${r.dps} dps, ${Math.round(r.tenir)}s${r.ov ? ", soin" : ", aucun soin"})`);

  const meilleurSansSoin = remplacants.find(r => !r.ov);
  if (meilleurSansSoin) {
    const ecart = (avant.dps * avant.tenir) / meilleurSansSoin.place;
    console.log(`\n   → le soin rapporte ${Math.round((ecart - 1) * 100)} % de dégâts placés`
      + ` de plus que le meilleur objet sans soin à la même place.`);
  }

  srv.close(); w.close(); process.exit(0);
})().catch(e => { console.error(e); srv.close(); process.exit(1); });
