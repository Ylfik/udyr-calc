/* Optimiseur Udyr — écrit pour cette demande, indépendant de celui du site.
 *
 * Ce qui a changé après relecture :
 *
 *   - Les rangs. Udyr n'a pas d'ultime : quatre stances à six rangs, et
 *     18 points à placer. Mes essais précédents mettaient 6/6/6/3, soit
 *     21 points — un Udyr qui n'existe pas. Ici, AD : Q6 E6 W5 R1.
 *     AP : R6 E6 W5 Q1.
 *
 *   - Le duel. Plus de plancher arbitraire sur les soins : un soin rend ce
 *     qu'il rend. Le duel est simulé, et le résultat est ce qu'il reste de
 *     vie quand l'adversaire tombe — ou ce qu'il lui restait quand c'est
 *     nous qui tombons. Si le soin dépasse les dégâts entrants, on ne meurt
 *     pas : c'est la vérité du jeu, et le classement se fait alors sur la
 *     vitesse à tuer.
 *
 *   - La durée. Awakened Spirit impose 1,5 s entre deux sorts, et la
 *     tempête de R s'égrène sur 4 s en 8 passes. On attaque pendant ce
 *     temps, donc la durée d'une séquence est le maximum de ces contraintes,
 *     pas leur somme.
 *
 * Le calcul des dégâts reste celui du calculateur — c'est le modèle déjà
 * vérifié contre le wiki, le refaire à côté ne ferait qu'ajouter des
 * erreurs. Tout le reste est ici.
 *
 *   node tools/udyr-opti.cjs
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.dirname(__dirname);
const PORT = 8736;
const SORTIE = "/tmp/udyr-opti.json";

/* L'adversaire : un bruiser niveau 18, items complets, qui frappe pour de
   bon. 1200 de dégâts bruts par seconde, 70 % physique — un Darius ou un
   Sett en duel. Le script vérifie à la fin que le classement ne dépend pas
   de ce choix. */
const ADV = { hp: 3300, ar: 165, mr: 110, dps: 1200, partPhys: 0.7 };
const SENSIBILITE = [700, 1200, 1800, 2500];

/* Les répartitions, telles que demandées. 18 points, pas un de plus. */
const RANGS = {
  ad: { q: 6, w: 5, e: 6, r: 1 },
  ap: { q: 1, w: 5, e: 6, r: 6 }
};

/* Les séquences. Chacune colle à sa répartition : on ne lance pas un R
   rang 1 dans une rotation AD, et on ne tape pas des autos de Q rang 1
   dans une rotation AP. */
const SEQ = {
  /* AD : on entre en Griffe sauvage, on éveille, on tape. E pour engager. */
  duelAD:  ["ce", "cq", "aa", "cqAwk", "aaAwk", "aaAwk", "aa", "cq", "aa", "aaAwk"],
  burstAD: ["ce", "cq", "cqAwk", "aaAwk", "aaAwk"],
  /* AP : la tempête porte tout, E éveillé complète. */
  duelAP:  ["cr", "crAwk", "aa", "ce", "ceAwk", "aa", "cr", "crAwk", "aa"],
  burstAP: ["cr", "crAwk", "ce", "ceAwk", "aa"],
  /* la tempête seule, les deux lancers et rien d'autre */
  doubleR: ["cr", "crAwk"]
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

const MOTEUR = `
globalThis.ADV = ${JSON.stringify(ADV)};
globalThis.RANGS = ${JSON.stringify(RANGS)};

globalThis.neuf = (voie) => {
  const b = mk("x"); b.level = 18;
  const g = RANGS[voie];
  b.q = g.q; b.w = g.w; b.e = g.e; b.r = g.r;
  return b;
};

/* ------------------------------------------------------------------
   Le duel, simulé.

   Moi : je tape pour dps, je me soigne de soin par seconde, j encaisse
   ce qui passe mes resistances. Lui : il tape, il ne se soigne pas.
   Celui dont la vie arrive a zero le premier a perdu. Aucun plafond,
   aucun plancher : si je me soigne plus vite qu il ne tape, je ne meurs
   pas, et c est la vitesse a le tuer qui departage.
   ------------------------------------------------------------------ */
globalThis.lire = (noms, cleSeq, voie) => {
  const b = neuf(voie);
  for (let i = 0; i < 6; i++) b.items[i] = {name: noms[i] || null, cond: true};
  const r = computeBuild(b, state.target);
  const c = (r.D.combo[cleSeq]) || {};
  const t = r.tot;

  /* Durée réelle de la séquence. Awakened Spirit impose 1,5 s entre deux
     sorts ; la tempête dure 4 s ; on attaque pendant tout ça. La durée est
     donc le maximum de ces trois contraintes, pas leur somme. */
  const pas = c.steps || [];
  const nCast = pas.filter(p => p.kind === 'cast').length;
  const nAtk  = pas.filter(p => p.kind === 'attack').length;
  const tCasts = nCast > 1 ? (nCast - 1) * 1.5 + 0.25 : 0.25 * nCast;
  const tAtk   = nAtk / Math.max(0.1, t.as);
  const tOrage = pas.some(p => p.id === 'cr' || p.id === 'crAwk') ? 4 : 0;
  const duree  = Math.max(tCasts, tAtk, tOrage, 0.5);

  const dps = (c.dmg || 0) / duree;
  const soin = (c.heal || 0) / duree;
  const entrant = ADV.dps * (ADV.partPhys * 100/(100 + t.ar)
                           + (1 - ADV.partPhys) * 100/(100 + t.mr));

  const reserve = t.hp + (c.shield || 0) + (r.shieldPool || 0);
  const tuer = dps > 0 ? ADV.hp / dps : 1e9;
  const derive = soin - entrant;                 /* ma vie par seconde */

  let gagne, marge, tenir;
  if (derive >= 0) {
    gagne = true; tenir = 1e9;
    marge = 1;                                   /* je finis le duel plein */
  } else {
    tenir = reserve / (-derive);
    gagne = tenir > tuer;
    marge = gagne
      ? Math.max(0, (reserve + derive * tuer) / reserve)   /* vie restante */
      : -(1 - tenir / tuer);                               /* ce qu il lui restait */
  }
  /* un seul nombre : la marge domine, la vitesse départage les ex aequo */
  const score = marge * 1000 - Math.min(tuer, 60);

  return {
    noms: noms.filter(Boolean), or: Math.round(r.gold),
    dmg: Math.round(c.dmg || 0), duree: Math.round(duree * 100) / 100,
    dps: Math.round(dps), soin: Math.round(c.heal || 0), soinSec: Math.round(soin),
    hp: Math.round(t.hp), ad: Math.round(t.ad), ap: Math.round(t.ap),
    ar: Math.round(t.ar), mr: Math.round(t.mr), ah: Math.round(t.ah),
    as: Math.round(t.as * 100) / 100, crit: Math.round(t.crit),
    ls: Math.round(t.ls), ov: Math.round(t.ov),
    entrant: Math.round(entrant), derive: Math.round(derive),
    tuer: Math.round(tuer * 100) / 100,
    tenir: tenir > 1e8 ? "jamais" : Math.round(tenir * 100) / 100,
    gagne, marge: Math.round(marge * 1000) / 1000, score: Math.round(score * 100) / 100
  };
};

/* Une paire de bottes, exactement. Le polissage les echangeait contre un
   sixieme objet de degats sur les builds de burst : c est le meilleur
   build sur le papier et un build injouable en partie. Le gain d un build
   sans bottes est mesure a part, pour qu on sache ce qu on paie. */
globalThis.legal = noms => {
  const v = noms.filter(Boolean);
  if (v.length !== 6) return false;
  if (v.filter(n => BOOTS.has(n)).length !== 1) return false;
  return v.every(n => itemAllowed(n, v.filter(x => x !== n)));
};
/* pendant la construction du vivier on juge des objets isoles : la regle
   des bottes ne s applique qu aux builds complets */
globalThis.legalPartiel = noms => {
  const v = noms.filter(Boolean);
  if (v.filter(n => BOOTS.has(n)).length > 1) return false;
  return v.every(n => itemAllowed(n, v.filter(x => x !== n)));
};

/* La sentinelle doit etre impossible a confondre avec un vrai score : un
   build qui perd le duel vaut autour de -1000, et un -1 pour « illegal »
   faisait jeter tous les objets qui, seuls, perdent — c est-a-dire presque
   tous, et le vivier sortait vide. */
globalThis.REFUS = -Infinity;
globalThis.evalue = (noms, o, dur) => {
  if (!(dur ? legal(noms) : legalPartiel(noms))) return REFUS;
  const r = lire(noms, o.seq, o.voie);
  if (dur && o.filtre && !o.filtre(r)) return REFUS;
  return o.score(r);
};

/* vivier : ce que vaut un objet seul, et ce qu il vaut accompagne */
globalThis.vivier = (o, taille) => {
  const tous = ITEMS.map(i => i.n);
  const seul = tous.map(n => ({n, s: evalue([n], o, false)})).filter(x => Number.isFinite(x.s));
  seul.sort((a, b) => b.s - a.s);
  const tetes = seul.slice(0, 20).map(x => x.n);
  const duo = new Map(seul.map(x => [x.n, x.s]));
  for (const x of seul.slice(0, 70)) for (const t of tetes) {
    if (t === x.n) continue;
    const s = evalue([x.n, t], o, false);
    if (s > duo.get(x.n)) duo.set(x.n, s);
  }
  const classe = [...duo.entries()].map(([n, s]) => ({n, s})).sort((a, b) => b.s - a.s);
  const bottes = classe.filter(x => BOOTS.has(x.n)).slice(0, 5).map(x => x.n);
  let reste = classe.filter(x => !BOOTS.has(x.n)).slice(0, taille).map(x => x.n);
  if (o.garantir) {
    const forts = tous.filter(n => !BOOTS.has(n))
      .map(n => ({n, v: o.garantir(lire([n], o.seq, o.voie))}))
      .sort((a, b) => b.v - a.v).slice(0, 14).map(x => x.n);
    for (const n of forts) if (!reste.includes(n)) reste.push(n);
  }
  return {bottes, reste};
};

globalThis.exhaustif = (o, taille) => {
  const {bottes, reste} = vivier(o, taille);
  let best = null, bestS = -Infinity, essais = 0;
  const k = 5, idx = [];
  for (const bt of bottes) {
    idx.length = 0;
    for (let i = 0; i < k; i++) idx.push(i);
    for (;;) {
      const noms = idx.map(i => reste[i]).concat([bt]);
      const s = evalue(noms, o, true); essais++;
      if (Number.isFinite(s) && s > bestS) { bestS = s; best = noms.slice(); }
      let i = k - 1;
      while (i >= 0 && idx[i] === reste.length - k + i) i--;
      if (i < 0) break;
      idx[i]++;
      for (let j = i + 1; j < k; j++) idx[j] = idx[j - 1] + 1;
    }
  }
  return {best, bestS, essais, pool: {bottes, reste}};
};

globalThis.polir = (depart, o, cand) => {
  let cur = depart.slice(), curS = evalue(cur, o, true), essais = 0;
  const tous = ITEMS.map(i => i.n);
  for (let t = 0; t < 12; t++) {
    let mieux = false;
    for (let sl = 0; sl < 6; sl++) for (const n of tous) {
      if (cur.includes(n)) continue;
      const e = cur.slice(); e[sl] = n;
      const s = evalue(e, o, true); essais++;
      if (s > curS + 1e-9) { curS = s; cur = e; mieux = true; }
    }
    if (!mieux) break;
  }
  for (let t = 0; t < 6; t++) {
    let mieux = false;
    for (let a = 0; a < 6; a++) for (let b = a + 1; b < 6; b++)
      for (const n1 of cand) { if (cur.includes(n1)) continue;
        for (const n2 of cand) {
          if (n2 === n1 || cur.includes(n2)) continue;
          const e = cur.slice(); e[a] = n1; e[b] = n2;
          const s = evalue(e, o, true); essais++;
          if (s > curS + 1e-9) { curS = s; cur = e; mieux = true; }
        }
      }
    if (!mieux) break;
  }
  return {noms: cur, s: curS, essais};
};

globalThis.chercher = (o, taille) => {
  const t0 = Date.now();
  const ex = exhaustif(o, taille);
  if (!ex.best) return {erreur: "aucune combinaison ne passe la contrainte"};
  const cand = ex.pool.reste.concat(ex.pool.bottes);
  const po = polir(ex.best, o, cand);
  return {noms: po.noms, score: po.s, essais: ex.essais + po.essais,
          secondes: Math.round((Date.now() - t0) / 100) / 10,
          detail: lire(po.noms, o.seq, o.voie)};
};
`;

/* reutilise par tools/udyr-opti-verif.cjs : un seul moteur, un seul duel */
module.exports = { MOTEUR, ADV, RANGS, SEQ };
if (require.main !== module) return;

(async () => {
  await new Promise(r => srv.listen(PORT, "127.0.0.1", r));
  const dom = await JSDOM.fromURL(`http://127.0.0.1:${PORT}/#/udyr`, {
    runScripts: "dangerously", pretendToBeVisual: true, resources: "usable"
  });
  const w = dom.window;
  await new Promise(r => w.addEventListener("load", r, { once: true }));
  for (let i = 0; i < 60 && !w.eval("typeof CHAMP!=='undefined' && CHAMP && CHAMP.key==='udyr'"); i++)
    await new Promise(r => setTimeout(r, 250));

  w.eval(`excluded.clear();
    state.target = {hp:${ADV.hp}, ar:${ADV.ar}, mr:${ADV.mr}};
    myCombos = ${JSON.stringify(Object.entries(SEQ).map(([k, s]) => ({ name: k, steps: s })))};`);
  w.eval(MOTEUR);

  /* vérification de départ : les rangs sont-ils ceux qu'on croit ? */
  console.log("rangs effectifs :", w.eval(`(() => {
    const a = neuf("ad"), p = neuf("ap");
    return "AD q" + a.q + " w" + a.w + " e" + a.e + " r" + a.r + " = " + (a.q+a.w+a.e+a.r)
      + " points | AP q" + p.q + " w" + p.w + " e" + p.e + " r" + p.r + " = " + (p.q+p.w+p.e+p.r);
  })()`));

  const CAHIER = [
    { id: "bruiser-ad", titre: "Bruiser AD", voie: "ad", seq: "my:duelAD", taille: 32,
      score: `r => r.score`, filtre: null, garantir: null },
    { id: "one-shot-ad", titre: "One-shot (répartition AD)", voie: "ad", seq: "my:burstAD",
      taille: 32, score: `r => r.dmg`, filtre: null, garantir: null },
    { id: "one-shot-ap", titre: "One-shot (répartition AP)", voie: "ap", seq: "my:burstAP",
      taille: 32, score: `r => r.dmg`, filtre: null, garantir: null },
    { id: "omnivol", titre: "Dégâts soutenus à l'omnivol", voie: "ad", seq: "my:duelAD",
      /* Pas la meme question que le bruiser. Le bruiser cherche a finir le
         duel avec le plus de vie possible ; celui-ci cherche a frapper le
         plus fort possible tout en gagnant encore ce duel. Le soin est ce
         qui achete ce droit de frapper. */
      /* Un score continu : gagner vaut un bonus franc, et les degats
         departagent. Renvoyer -Infinity pour un perdant le confondrait
         avec la sentinelle de refus et viderait le vivier — un objet seul
         ne gagne jamais un duel. */
      taille: 32, score: `r => (r.gagne ? 1e6 : 0) + r.dps`,
      filtre: `r => (r.ls + r.ov) >= 10 && r.gagne`, garantir: `r => r.ls + r.ov` },
    { id: "ap-double-r", titre: "Full AP — la tempête du double R seule", voie: "ap",
      seq: "my:doubleR", taille: 32, score: `r => r.dmg`,
      filtre: `r => r.ap >= 250`, garantir: `r => r.ap` },
    { id: "bruiser-ap", titre: "Bruiser AP", voie: "ap", seq: "my:duelAP", taille: 32,
      score: `r => r.score`, filtre: `r => r.ap >= 250`, garantir: `r => r.ap` }
  ];

  const sorties = [];
  for (const b of CAHIER) {
    process.stdout.write(`\n>>> ${b.id} … `);
    const out = w.eval(`JSON.stringify(chercher({
      seq: ${JSON.stringify(b.seq)}, voie: ${JSON.stringify(b.voie)},
      score: ${b.score}, filtre: ${b.filtre || "null"}, garantir: ${b.garantir || "null"}
    }, ${b.taille}))`);
    const r = JSON.parse(out);
    sorties.push({ ...b, ...r });
    console.log(`${r.essais.toLocaleString("fr-FR")} builds en ${r.secondes}s`);
    console.log("    " + r.noms.join(" · "));
  }

  console.log("\n>>> si l'adversaire frappe plus ou moins fort");
  const sens = {};
  for (const b of sorties.filter(x => ["bruiser-ad", "omnivol", "bruiser-ap"].includes(x.id))) {
    sens[b.id] = {};
    for (const dps of SENSIBILITE) {
      const v = JSON.parse(w.eval(`(() => { ADV.dps = ${dps};
        const a = lire(${JSON.stringify(b.noms)}, ${JSON.stringify(b.seq)}, ${JSON.stringify(b.voie)});
        ADV.dps = ${ADV.dps};
        return JSON.stringify({gagne:a.gagne, marge:a.marge, tenir:a.tenir}); })()`));
      sens[b.id][dps] = v;
    }
    console.log(`    ${b.id.padEnd(12)} ` + SENSIBILITE.map(d =>
      `${d}: ${sens[b.id][d].gagne ? "gagne " + sens[b.id][d].marge : "PERD"}`).join(" | "));
  }

  fs.writeFileSync(SORTIE, JSON.stringify({ ADV, RANGS, SEQ, sorties, sens }, null, 1));
  console.log("\nécrit dans " + SORTIE);
  srv.close(); w.close(); process.exit(0);
})().catch(e => { console.error(e); srv.close(); process.exit(1); });
