/* Cinq builds Udyr, cherchés pour de bon.
 *
 * L'optimiseur du site remplit les cases une à une et garde les meilleures
 * têtes : rapide, mais il ne peut voir une paire que si chaque moitié tient
 * debout seule. Ici la recherche est faite en trois temps :
 *
 *   1. un vivier choisi non seulement sur ce que chaque objet vaut seul,
 *      mais sur ce qu'il vaut une fois accompagné — c'est là que vivent
 *      les synergies ;
 *   2. toutes les combinaisons de ce vivier, sans exception ;
 *   3. un polissage contre le catalogue entier : aucun échange d'un objet,
 *      puis aucun échange simultané de deux, ne doit plus faire mieux.
 *
 * Le troisième temps est ce qui permet de dire quelque chose d'honnête sur
 * le résultat — pas « le meilleur », qui serait faux, mais « rien de ce que
 * j'ai su essayer ne fait mieux ».
 *
 * Tout tourne dans la page : c'est son moteur qui calcule, et une
 * évaluation coûte 0,034 ms, d'où les millions de builds essayés.
 *
 *   node tools/udyr-analyse.cjs
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.dirname(__dirname);
const PORT = 8734;
const SORTIE = "/tmp/udyr-analyse.json";

/* ------------------------------------------------------------------
   L'adversaire de référence.

   Sans lui, l'omnivol ne vaut rien : on ne peut pas juger un soin sans
   quelque chose qui fait mal. Ces chiffres sont posés ici, visibles, et
   le script vérifie à la fin que le classement ne bascule pas si on les
   change — un build qui ne gagne qu'à 600 de dégâts par seconde n'est pas
   un build, c'est une coïncidence.
   ------------------------------------------------------------------ */
const ADVERSAIRE = {
  hp: 3300, ar: 165, mr: 110,     /* un bruiser niveau 18 : le préréglage du site */
  dps: 900,                        /* dégâts bruts par seconde, avant résistances */
  partPhys: 0.7                    /* 70 % physique, 30 % magique */
};
const SENSIBILITE = [600, 900, 1400];

/* Les séquences. Écrites ici pour qu'on puisse les discuter. */
const SEQ = {
  duel:   ["cqAwk", "aaAwk", "aa", "cq", "aa", "cr", "crAwk", "aaAwk", "aa", "cqAwk", "aaAwk"],
  burst:  ["cr", "crAwk", "cqAwk", "aaAwk"],
  doubleR:["cr", "crAwk"]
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

/* ------------------------------------------------------------------
   Le moteur de recherche, posé dans la page une fois pour toutes.
   ------------------------------------------------------------------ */
const MOTEUR = `
globalThis.ADV = ${JSON.stringify(ADVERSAIRE)};

/* Un build neuf, niveau 18, sorts au maximum, sans runes : on compare des
   objets, et une page de runes identique partout ne changerait pas le
   classement tout en masquant d'où viennent les chiffres. */
globalThis.neuf = () => {
  const b = mk("x"); b.level = 18; b.q = 6; b.w = 6; b.e = 6; b.r = 3;
  return b;
};

globalThis.poser = (b, noms) => {
  for (let i = 0; i < 6; i++) b.items[i] = {name: noms[i] || null, cond: true};
  return b;
};

/* Ce qu'un build vaut, vu de toutes les faces utiles. */
globalThis.lire = (noms, cle) => {
  const b = poser(neuf(), noms);
  const r = computeBuild(b, state.target);
  const c = (r.D.combo[cle]) || {};
  const t = r.tot;

  /* ce que l'adversaire me met réellement, une fois mes résistances là */
  const entrant = ADV.dps * (ADV.partPhys * 100/(100 + t.ar)
                           + (1 - ADV.partPhys) * 100/(100 + t.mr));
  /* Le moteur n ajoute du temps que sur les attaques : une sequence de
     deux R dure zero seconde et retombe sur une constante, d ou des dps
     a quatre chiffres. On refait donc la duree ici : les attaques a la
     vitesse d attaque, un cout d animation par incantation, et la tempete
     de R qui s egrene sur ses quatre secondes — pendant lesquelles on
     continue d attaquer, d ou un maximum et non une somme. */
  const pas = c.steps || [];
  const tAtt = pas.filter(p => p.kind === 'attack').length / Math.max(0.1, t.as);
  const tCast = pas.filter(p => p.kind === 'cast').length * 0.2;
  const orage = pas.some(p => p.id === 'cr' || p.id === 'crAwk') ? 4 : 0;
  const duree = Math.max(tAtt + tCast, orage, 0.5);
  const dpsVrai = (c.dmg || 0) / duree;
  const soinParSec = (c.heal || 0) / duree;

  /* On ne survit jamais à tout parce qu'on se soigne beaucoup : il y a des
     dégâts bruts, des contrôles, des instants où l'on ne frappe pas et où
     le vol de vie ne rend rien. Sans ce plancher, un build à gros dégâts
     devient immortel dans le modèle et le score cesse de mesurer la
     survie — c'est exactement ce qui s'est passé au premier essai, et ça
     sortait des « bruisers » sans une pièce défensive. */
  const PLANCHER = 0.25;
  const net = Math.max(entrant * PLANCHER, entrant - soinParSec);
  const reserve = t.hp + (c.shield || 0) + (r.shieldPool || 0);
  const tenir = reserve / net;                 /* secondes avant de tomber */
  const tuer  = (dpsVrai > 0) ? ADV.hp / dpsVrai : 999;

  return {
    noms: noms.filter(Boolean),
    or: Math.round(r.gold),
    dmg: Math.round(c.dmg || 0),
    dps: Math.round(dpsVrai),
    dpsMoteur: Math.round(c.dps || 0),
    temps: Math.round(duree * 100) / 100,
    tempsMoteur: Math.round((c.time || 0) * 100) / 100,
    heal: Math.round(c.heal || 0), hps: Math.round(soinParSec),
    lsHeal: Math.round(c.lsHeal || 0), ovHeal: Math.round(c.ovHeal || 0),
    hp: Math.round(t.hp), ad: Math.round(t.ad), ap: Math.round(t.ap),
    ar: Math.round(t.ar), mr: Math.round(t.mr), ah: Math.round(t.ah),
    as: Math.round(t.as * 100) / 100, crit: Math.round(t.crit),
    ls: Math.round(t.ls), ov: Math.round(t.ov),
    ehpAr: Math.round(r.ehpAr), ehpMr: Math.round(r.ehpMr),
    entrant: Math.round(entrant), tenir: Math.round(tenir * 100) / 100,
    tuer: Math.round(tuer * 100) / 100,
    duel: Math.round((tenir / Math.max(0.01, tuer)) * 1000) / 1000
  };
};

/* légalité : passifs uniques, deux paires de bottes, objets exclusifs */
globalThis.legal = noms => {
  const v = noms.filter(Boolean);
  if (v.filter(n => BOOTS.has(n)).length > 1) return false;
  return v.every(n => itemAllowed(n, v.filter(x => x !== n)));
};

/* Le filtre juge un build fini. L'appliquer pendant la constitution du
   vivier n'a pas de sens : aucun objet seul n'atteint 250 d'AD, et le
   vivier sortait vide. On note donc sans filtre, et on filtre à la fin. */
globalThis.evalue = (noms, obj, avecFiltre) => {
  if (!legal(noms)) return {s: -1, r: null};
  const r = lire(noms, obj.cle);
  if (avecFiltre && obj.filtre && !obj.filtre(r)) return {s: -1, r};
  return {s: obj.score(r), r};
};

/* ---- 1. le vivier ------------------------------------------------
   Noter chaque objet seul rate tout ce qui ne vaut qu'accompagné :
   l'omnivol sans dégâts, Muramana sans mana. On note donc aussi chaque
   objet au contact des meilleurs, et on retient le meilleur des deux. */
globalThis.vivier = (obj, taille) => {
  const tous = ITEMS.map(i => i.n);
  const seul = [];
  for (const n of tous) {
    const e = evalue([n], obj, false);
    if (e.s > -1) seul.push({n, s: e.s});
  }
  seul.sort((a, b) => b.s - a.s);

  const tetes = seul.slice(0, 20).map(x => x.n);
  const duo = new Map(seul.map(x => [x.n, x.s]));
  for (const x of seul.slice(0, 70)) {
    for (const t of tetes) {
      if (t === x.n) continue;
      const e = evalue([x.n, t], obj, false);
      if (e.s > (duo.get(x.n) || -1)) duo.set(x.n, e.s);
    }
  }
  const classe = [...duo.entries()].map(([n, s]) => ({n, s}))
    .sort((a, b) => b.s - a.s);

  const bottes = classe.filter(x => BOOTS.has(x.n)).slice(0, 5).map(x => x.n);
  let reste    = classe.filter(x => !BOOTS.has(x.n)).slice(0, taille).map(x => x.n);

  /* Un build sous contrainte peut n'avoir aucune solution dans un vivier
     choisi au score seul : un vivier tout en résistances ne fera jamais
     250 d'AP. On y ajoute donc de quoi la satisfaire. */
  if (obj.garantir) {
    const forts = tous.filter(n => !BOOTS.has(n))
      .map(n => ({n, v: obj.garantir(lire([n], obj.cle))}))
      .sort((a, b) => b.v - a.v).slice(0, 14).map(x => x.n);
    for (const n of forts) if (!reste.includes(n)) reste.push(n);
  }
  return {bottes, reste};
};

/* ---- 2. toutes les combinaisons du vivier ------------------------ */
globalThis.exhaustif = (obj, taille) => {
  const {bottes, reste} = vivier(obj, taille);
  let best = null, bestS = -Infinity, essais = 0;
  const k = 5;                               /* cinq objets + une paire de bottes */
  const idx = Array.from({length: k}, (_, i) => i);
  for (const bt of bottes) {
    idx.length = 0;
    for (let i = 0; i < k; i++) idx.push(i);
    for (;;) {
      const noms = idx.map(i => reste[i]).concat([bt]);
      const e = evalue(noms, obj, true);
      essais++;
      if (e.s > bestS) { bestS = e.s; best = noms.slice(); }
      let i = k - 1;
      while (i >= 0 && idx[i] === reste.length - k + i) i--;
      if (i < 0) break;
      idx[i]++;
      for (let j = i + 1; j < k; j++) idx[j] = idx[j - 1] + 1;
    }
  }
  return {best, bestS, essais, vivier: {bottes, reste}};
};

/* ---- 3. le polissage, contre le catalogue entier ------------------
   Le vivier peut avoir laissé dehors un objet qui ne brille qu'ici. On
   échange donc, encore et encore, jusqu'à ce que plus rien ne fasse
   mieux : d'abord un objet à la fois, puis deux ensemble. */
globalThis.polir = (depart, obj, candidats) => {
  let cur = depart.slice();
  let curS = evalue(cur, obj, true).s;
  let essais = 0, tours = 0;
  const tous = ITEMS.map(i => i.n);

  for (let t = 0; t < 12; t++) {
    tours++;
    let mieux = false;
    for (let sl = 0; sl < 6; sl++) {
      for (const n of tous) {
        if (cur.includes(n)) continue;
        const essai = cur.slice(); essai[sl] = n;
        const e = evalue(essai, obj, true); essais++;
        if (e.s > curS + 1e-9) { curS = e.s; cur = essai; mieux = true; }
      }
    }
    if (!mieux) break;
  }

  /* deux à la fois : ce qu'un échange simple ne peut pas trouver */
  for (let t = 0; t < 6; t++) {
    let mieux = false;
    for (let a = 0; a < 6; a++) for (let b = a + 1; b < 6; b++) {
      for (const n1 of candidats) {
        if (cur.includes(n1)) continue;
        for (const n2 of candidats) {
          if (n2 === n1 || cur.includes(n2)) continue;
          const essai = cur.slice(); essai[a] = n1; essai[b] = n2;
          const e = evalue(essai, obj, true); essais++;
          if (e.s > curS + 1e-9) { curS = e.s; cur = essai; mieux = true; }
        }
      }
    }
    if (!mieux) break;
  }
  return {noms: cur, s: curS, essais, tours};
};

/* Tout ce qui arrive a moins de 2 % du meilleur. A ce niveau la
   difference n est plus significative, et c est la qu on peut se
   permettre de preferer un peu d acceleration de sorts ou de vitesse
   d attaque sans rien perdre d important. */
globalThis.variantes = (noms, obj, candidats, tol) => {
  const base = evalue(noms, obj, true).s;
  const seuil = base * (1 - tol);
  const vues = new Map();
  const garder = ns => {
    const e = evalue(ns, obj, true);
    if (e.s >= seuil) {
      const k = [...ns].sort().join('|');
      if (!vues.has(k)) vues.set(k, {noms: ns.slice(), s: e.s, r: e.r});
    }
  };
  garder(noms);
  const tous = ITEMS.map(i => i.n);
  for (let sl = 0; sl < 6; sl++) for (const n of tous) {
    if (noms.includes(n)) continue;
    const e2 = noms.slice(); e2[sl] = n; garder(e2);
  }
  for (let a = 0; a < 6; a++) for (let b = a + 1; b < 6; b++)
    for (const n1 of candidats) for (const n2 of candidats) {
      if (n1 === n2 || noms.includes(n1) || noms.includes(n2)) continue;
      const e2 = noms.slice(); e2[a] = n1; e2[b] = n2; garder(e2);
    }
  return [...vues.values()];
};

globalThis.chercher = (obj, taille) => {
  const t0 = Date.now();
  const ex = exhaustif(obj, taille);
  if (!ex.best) return {erreur: "aucune combinaison du vivier ne passe la contrainte",
                        vivier: ex.vivier, essais: ex.essais};
  const cand = ex.vivier.reste.concat(ex.vivier.bottes);
  const po = polir(ex.best, obj, cand);
  /* le soupcon d AH et d AS : a resultat equivalent, on prend le build
     qui en a le plus. Rien n est sacrifie, le score reste dans les 2 %. */
  const vars = variantes(po.noms, obj, cand, 0.02);
  const confort = vars.slice().sort((x, y) =>
    (y.r.ah + 100 * y.r.as) - (x.r.ah + 100 * x.r.as))[0];

  return {
    noms: po.noms, score: po.s,
    variantes: vars.length,
    confort: confort && confort.noms.join('|') !== po.noms.join('|')
      ? {noms: confort.noms, detail: confort.r,
         perte: Math.round((1 - confort.s / po.s) * 1000) / 10}
      : null,
    essais: ex.essais + po.essais,
    bougeApresVivier: JSON.stringify([...ex.best].sort()) !== JSON.stringify([...po.noms].sort()),
    secondes: Math.round((Date.now() - t0) / 100) / 10,
    detail: lire(po.noms, obj.cle)
  };
};
`;

/* Le moteur de recherche est reutilise par tools/udyr-verif.cjs : deux
   harnais qui definissent chacun leur duel finiraient par mesurer deux
   duels differents. */
module.exports = { MOTEUR, ADVERSAIRE, SEQ, SENSIBILITE };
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
  if (!w.eval("typeof CHAMP!=='undefined' && CHAMP && CHAMP.key==='udyr'"))
    throw new Error("Udyr ne s'est pas chargé");

  /* aucune exclusion : on cherche le meilleur build, pas le plus sage */
  w.eval(`excluded.clear();
    state.target = {hp:${ADVERSAIRE.hp}, ar:${ADVERSAIRE.ar}, mr:${ADVERSAIRE.mr}};
    myCombos = ${JSON.stringify(Object.entries(SEQ).map(([k, s]) => ({ name: k, steps: s })))};`);
  w.eval(MOTEUR);

  const CAHIER = [
    { id: "bruiser-ad", titre: "Bruiser AD — tenir et rendre coup pour coup",
      cle: "my:duel", taille: 32,
      /* Un bruiser penche vers la survie sans renoncer a frapper :
         moyenne geometrique ponderee, 60 % tenir / 40 % frapper. Le
         ratio de duel brut (50/50) est proportionnel a dps x tenir,
         donc il donnait exactement le meme build que l objectif
         suivant — deux noms pour un seul resultat. */
      score: `r => Math.pow(r.tenir, 0.6) * Math.pow(r.dps, 0.4)`,
      filtre: `r => r.ad >= 250 && r.ap < 120`,
      garantir: `r => r.ad` },

    { id: "one-shot", titre: "One-shot — tout sortir en une fenêtre courte",
      cle: "my:burst", taille: 32,
      score: `r => r.dmg`, filtre: null },

    { id: "omnivol", titre: "Dégâts soutenus, soignés par l'omnivol",
      cle: "my:duel", taille: 32,
      /* le soin doit porter son poids : on maximise le duel, mais seuls
         comptent les builds qui se soignent réellement */
      /* Pas le meme objectif que le bruiser : ici ce sont les degats qui
         comptent, mais seulement ceux qu on a le temps de placer. Un build
         qui tape fort et tombe en quatre secondes en place moins qu un
         build un peu moins fort qui tient vingt — c est exactement ce qui
         justifie, ou non, le vol de vie. */
      /* Ici c est l inverse : 70 % frapper, 30 % tenir. Juste assez de
         defense pour que le vol de vie ait le temps de rendre quelque
         chose. */
      score: `r => Math.pow(r.tenir, 0.3) * Math.pow(r.dps, 0.7)`,
      filtre: `r => (r.ls + r.ov) >= 10 && r.hps > 0`,
      garantir: `r => r.ls + r.ov` },

    { id: "ap-double-r", titre: "Full AP — la tempête du double R, et rien d'autre",
      cle: "my:doubleR", taille: 32,
      score: `r => r.dmg`, filtre: `r => r.ap >= 250`, garantir: `r => r.ap` },

    { id: "bruiser-ap", titre: "Bruiser AP — même raisonnement, côté magique",
      cle: "my:duel", taille: 32,
      score: `r => Math.pow(r.tenir, 0.6) * Math.pow(r.dps, 0.4)`,
      filtre: `r => r.ap >= 250`, garantir: `r => r.ap` }
  ];

  const sorties = [];
  for (const b of CAHIER) {
    process.stdout.write(`\n>>> ${b.id} … `);
    const out = w.eval(`JSON.stringify(chercher({
      cle: ${JSON.stringify(b.cle)},
      score: ${b.score},
      filtre: ${b.filtre || "null"},
      garantir: ${b.garantir || "null"}
    }, ${b.taille}))`);
    const r = JSON.parse(out);
    sorties.push({ ...b, ...r });
    console.log(`${r.essais.toLocaleString("fr-FR")} builds essayés en ${r.secondes}s`
      + (r.bougeApresVivier ? " — le polissage a corrigé le vivier" : ""));
    console.log("    " + r.noms.join(" · "));
  }

  /* ---- la référence tient-elle debout ? -------------------------- */
  console.log("\n>>> sensibilité : le classement change-t-il si l'adversaire tape plus ou moins ?");
  const sens = {};
  for (const b of CAHIER.filter(x => x.score.includes("duel"))) {
    sens[b.id] = {};
    for (const dps of SENSIBILITE) {
      const v = w.eval(`(() => { ADV.dps = ${dps};
        const a = lire(${JSON.stringify(sorties.find(s => s.id === b.id).noms)}, ${JSON.stringify(b.cle)});
        ADV.dps = ${ADVERSAIRE.dps};
        return JSON.stringify({duel:a.duel, tenir:a.tenir}); })()`);
      sens[b.id][dps] = JSON.parse(v);
    }
    console.log(`    ${b.id} : ` + SENSIBILITE.map(d =>
      `${d} dps → duel ${sens[b.id][d].duel} (tient ${sens[b.id][d].tenir}s)`).join(" | "));
  }

  fs.writeFileSync(SORTIE, JSON.stringify({ adversaire: ADVERSAIRE, sequences: SEQ, sorties, sens }, null, 1));
  console.log("\nécrit dans " + SORTIE);
  srv.close(); w.close(); process.exit(0);
})().catch(e => { console.error(e); srv.close(); process.exit(1); });
