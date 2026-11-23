/**
 * buildRoute.js
 *
 * 配信APIの応答を組み立てる（通信の入口とは切り離してある）。
 *
 * ⚠️ **express から切り出してあるのは、テストできるようにするため。**
 *    実際に叩くには Firebase の ID トークンが要り、手元では作れない
 *    （サービスアカウント鍵が無いと custom token に署名できない）。
 *    中身だけはここで確かめられるようにしておく。
 *
 * ⚠️ **判断は `admin/lib` のものをそのまま使う。** 複製しないこと。
 *    規制の見立て（排気量・時間・重なり）が2か所に分かれると必ずずれる。
 */
"use strict";

// ⚠️ **区間ごとに条件が違うときも Valhalla で引く**（ナビは Valhalla 一択）。
//    条件がそろっていれば、中で `routeWithValhalla` をそのまま呼ぶ
const { routeWithValhallaSegmented, hasMixedConditions } = require("../../admin/lib/segmentedRoute");
const { keepsAlternate } = require("./alternateFilter");
const { simulate } = require("../../admin/lib/navSimulate");
const { normalized: normalizedAnnounce } = require("../../admin/lib/navGuide");
const { ATTRIBUTION } = require("../../admin/lib/restrictionOrigin");
const { encode: encodePolyline } = require("../../admin/lib/polyline");
const { toAppManeuver } = require("../../admin/lib/navManeuver");
const { corridorAlternates, makeLocate, overlapRatio, indexLine } = require("../../admin/lib/corridorAlternates");
const { BASE: DEFAULT_VALHALLA } = require("../../admin/lib/valhallaRoute");

/**
 * @param {object} body    受け取った依頼
 * @param {object} deps    { baseUrl, restrictionsFor }
 * @returns {{status:number, body:object}}
 */
/**
 * 引けた経路を、アプリが読める形にする。
 *
 * ⚠️ **代替ルートにも同じ形を使う。** 片方だけ直すと、選んだ候補によって
 *    出るものが変わる（有料の内訳・線の塗り分け・規制の警告）
 */
function toAppRoute(route) {
  const steps = route.steps.map((step, i) => ({
    // ⚠️ **アプリの生値に直して返すこと。** 中は camelCase、アプリの enum は
    //    kebab-case。そのまま渡すと `NavManeuver.from` が `.none` にして、
    //    **エラーも出ないまま曲がり角の案内が全部消える**（`lib/navManeuver.js`）
    maneuver: toAppManeuver(step.maneuver),
    instruction: step.instruction,
    roadName: step.roadName || null,
    spokenRoad: step.spokenRoad || null,
    roadNames: step.roadNames || [],
    intersectionName: step.intersectionName || null,
    // ⚠️ **標識の「〇〇方面」。** ここで詰め直すときに入れ忘れると、
    //    `admin/lib` が取り出していてもアプリには届かない（実際に抜けていた）
    towardNames: step.towardNames || [],
    // ⚠️ **一般道の推定の方面**（`admin/lib/towardPlaces.js`）。日本語の名前のあとに英語の名前が並ぶ。
    //    本物の看板（`towardNames`）とは分けて渡す（アプリは本物を先に使う）
    towardPlaces: step.towardPlaces || [],
    // ⚠️ **高速の IC・JCT の名前・出口番号・その先の道路。** 方面と同じく、
    //    ここで詰め直すときに入れ忘れるとアプリに届かない
    exitNames: step.exitNames || [],
    exitNumbers: step.exitNumbers || [],
    branchNames: step.branchNames || [],
    // ⚠️ **Valhalla の種類番号。** アプリは出口（20/21）の見分けに使う。
    //    `maneuver` は出口も入口も `ramp-*` なので、これが無いと
    //    高速の出口で「左の入口に入ります」と言う
    valhallaType: step.valhallaType,
    prefecture: step.prefecture || null,
    distanceMeters: step.distanceMeters,
    durationSeconds: step.durationSeconds,
    isCurvyAhead: !!step.isCurvyAhead,
    // ⚠️ **曲がる場所に信号があるか。** 案内を「この交差点で〜」に変えるのに使う
    //    （信号の無い交差点は今までどおり）
    atSignal: !!step.atSignal,
    // ⚠️ **曲がる地点の手前300mにある信号交差点までの距離（m・近い順）。** アプリは直前の案内で
    //    いまの位置から曲がる地点までの信号を数え、「2つ目の信号を右です」と言う（利用者の判断 2026-09-26）。
    //    古いアプリは読まない（今までどおり）
    signalsBefore: Array.isArray(step.signalsBefore) ? step.signalsBefore.filter(Number.isFinite) : [],
    // ⚠️ **曲がったあとに走る道の車線数。** アプリは「2車線以上のときだけ
    //    車線を言う」判断に使う（1車線の道で「左車線へ」と言わないため）。
    //    ⚠️ OSM 由来なので入っていない道がある（実測: 浦和所沢バイパスは
    //    片側2車線だがデータ上は1）。無い・1のときは黙ること
    laneCount: Number.isInteger(step.laneCount) ? step.laneCount : null,
    // ⚠️ **種類17（分岐を直進）で左右どちらの道へ分かれるか**（"left" / "right"）。
    //    アプリは「左車線に入ります」と言う。分からなければ null（今までどおり「分岐を直進」）
    forkSide: step.forkSide === "left" || step.forkSide === "right" ? step.forkSide : null,
    // ⚠️ **同じ側に道が何本もある曲がり角で、どれに入るか**（{count, position}。手前から数える）。
    //    アプリは「3本あるうちいちばん手前の道です」と言う。古いアプリは読まない
    turnChoice: step.turnChoice || null,
    // ⚠️ **本線を直進する所で、浅く分かれていく側道・ランプ**（{meters: 指示の始まりから, side, kind}）。
    //    アプリは手前で「この先、左の側道に入らず直進です」と言う（利用者の実走 2026-11-15）。古いアプリは読まない
    passForks: Array.isArray(step.passForks)
      ? step.passForks.filter((f) => Number.isFinite(f.meters) && (f.side === "left" || f.side === "right"))
        .map((f) => ({ meters: f.meters, side: f.side, kind: f.kind === "branch" ? "branch" : "sideRoad" }))
      : [],
    // ⚠️ **曲がる手前の道の片側の車線数。** アプリは2以上のとき「左折は左端・右折は右端の車線」を推定して言う。
    //    無い・1のときは黙ること（車線数を作らない）
    approachLaneCount: Number.isInteger(step.approachLaneCount) ? step.approachLaneCount : null,
    // ⚠️ **原付の二段階右折**（信号のある交差点・手前が片側3車線以上）。標識の例外は分からない
    twoStageRightTurn: step.twoStageRightTurn === true,
    roadKind: step.roadKind,
    //: **その指示のうち何mが有料か。** 指示の有料の旗は一部でも有料なら丸ごう立つ
    //  ので、画面の「通る道」が4倍に膨れていた（実測 6.8km → 28.4km）
    tollMeters: step.tollMeters,
    // ⚠️ 指示の `highway` の旗は一部でも立つ。実測: 27.2kmの指示のうち高速は9.2km
    expresswayMeters: step.expresswayMeters,
    beginIndex: step.beginIndex,
    endIndex: step.endIndex,
    // ⚠️ **番号で決めないこと。** 最後の1つだけを終点にすると、途中の
    //    立ち寄り先が「着いた」にならず、アプリが何も言わない（実機で報告）。
    //    区間の切れ目は `valhallaRoute.js` が印を付けている
    isLegEnd: step.isLegEnd === true || i === route.steps.length - 1,
  }));

  return {
        totalDistanceMeters: route.lengthMeters,
        totalDurationSeconds: route.durationSeconds,
        // ⚠️ **5桁で返す。** Valhalla の6桁のまま渡すと座標が10倍ずれる
        polyline: encodePolyline(route.points),
        steps,
        uTurns: route.uTurns,
        // ⚠️ **高速・有料・下道を分けたまま返すこと。** アプリはこれを読んで
        //    「有料」の札を出す。応答に入れ忘れていたため、自前エンジンでは
        //    その札が一度も出ていなかった（`ValhallaRouteService.hasTolls`）
        kindMeters: route.kindMeters,
        // ⚠️ **線を塗り分けるための本当の区間。** 指示の旗で塗ると、
        //    一部が高速なだけの国道まで高速の色になる（実機で報告）
        kindSpans: route.kindSpans,
        // ⚠️ **塞げずに残った「無駄な輪」の場所。** 経由地（おすすめ道路の出入口）が
        //    輪になっていると塞げないので、アプリが原因の道を外して組み立て直す
        wastefulLoopSpans: route.wastefulLoopSpans,
        // ⚠️ **経由地をずらした先。** 道の端・入口の輪（Uターン路）をほどくために、道の端や
        //    通る点を道に沿ってずらすことがある（`admin/lib/viaLoops.js`。上限は通る点300m・
        //    道の端1,000m）。アプリは地図のマーカーを実際に通る位置に描く（利用者の判断 2026-09-24:
        //    ツーリング3で国道286号の終点のマーカーが線から419m離れて見えた）。
        //    ⚠️ **番号でなく元の座標で渡す。** 重なった点をまとめる・区間ごとに引くと番号がずれる。
        //    向きを付けただけ（ずらしていない）ものは入れない
        movedVias: ((route.viaLoops && route.viaLoops.fixes) || [])
          .filter((f) => f.meters > 0 && Array.isArray(f.from) && Array.isArray(f.at))
          .map((f) => ({ from: f.from, to: f.at, meters: f.meters })),
        //: **避けきれなかった有料の距離。** `use_tolls: 0` は重みであって禁止ではない
        //  ので、代替路が無ければ通る。⚠️ **黙って通させないために必ず返す**
        //  （実機で報告: 有料を避ける設定なのに雁坂トンネル6.8kmを通り、画面は無言だった）
        tollUnavoidableMeters: route.tollUnavoidableMeters,
        ferryMeters: route.ferryMeters,
        arrivedSide: route.arrivedSide,
        // ⚠️ **避けきれなかった規制は必ず返す。** 黙って通させない
        restrictionTries: route.restrictionTries,
        restrictionHits: route.restrictionHits,
        restrictionSkipped: route.restrictionSkipped,
        restrictionPrefectures: route.restrictionPrefectures,
        // ⚠️ **避けきれなかったスマートIC（ETC専用）は必ず返す。** ETC車載器が無いと出入りできない。
        //    車載器なし（`etc: false`）で頼まれたときだけ入る
        etcOnlyIcs: route.etcOnlyIcs,
  };
}

/**
 * アプリの依頼から、経路を引く条件を作る。
 *
 * ⚠️ **調整ツールの画面（`admin/server.js` の `/api/valhalla/route`）もこれを通す**
 *    （利用者の要望 2026-09-27: Web とアプリのルート生成が同じ条件になるか確認したい）。
 *    実測: 画面が別に条件を組んでいたため、既定が違い（目的地の手前の車線側・未確認の規制候補）、
 *    同じ出発地・目的地24本のうち5本で道が違った。**条件を足すときはここだけ直すこと**
 * @returns 条件（`routeWithValhallaSegmented` の `opts`）。from / to が無ければ null
 */
function routeOptionsFromBody(body, deps = {}) {
  // ⚠️ `excludeTolls` を取り出し忘れないこと。下で渡しているのに取り出しておらず
  //    ReferenceError で窓口ごと500を返した前例がある（`stopAt` で同じことをやった）
  const { from, to, vias, variant, displacement, avoidHighways, avoidTolls, excludeTolls,
          avoidFerries, alternates, etc,
          arriveOnNearSide, roadNameStyle,
          at, isHoliday, stopAt, throughStopAt, heading, headingTolerance, viaHeadings,
          legConditions, avoidPoints } = body || {};
  const ok = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
  if (!ok(from) || !ok(to)) return null;

  // ⚠️ **区間ごとの条件は、形が正しいときだけ使う。** 崩れた値で区間ごとに引くと、
  //    避けたい区間で有料・高速に乗せることになる。使わないときは全体の条件で引く
  //    （アプリは全体の条件に「一番厳しい組み合わせ」を入れて送ってくる）
  const conditions = Array.isArray(legConditions)
    && legConditions.every((c) => c && typeof c === "object"
      && typeof c.avoidTolls === "boolean" && typeof c.avoidHighways === "boolean")
    ? legConditions.map((c) => ({ avoidTolls: c.avoidTolls, avoidHighways: c.avoidHighways }))
    : undefined;

  return {
    legConditions: conditions,
    vias: Array.isArray(vias) ? vias : [],
    // ⚠️ ナビ中の「渋滞を避ける」: 通らない点（[経度, 緯度]）。中身は `routeWithValhalla` が確かめて上限で切る
    avoidPoints: Array.isArray(avoidPoints) ? avoidPoints : undefined,
    // ⚠️ **止まる場所（立ち寄り先）の番号。** ここが空だと経由地が全部
    //    「通るだけ」になり、着いても知らせられない
    stopAt: Array.isArray(stopAt) ? stopAt : [],
    // ⚠️ **おすすめ道路の終点。** 立ち寄るが、その場で引き返させない
    //    （`admin/lib/valhallaRoute.js` の `locationType` を読むこと）
    throughStopAt: Array.isArray(throughStopAt) ? throughStopAt.filter(Number.isInteger) : [],
    // ⚠️ **走っている向き。** 引き直しのときに渡すと、その場で向きを変えさせず
    //    そのまま進んで小道で回り込む経路になる（`lib/valhallaRoute.js`）
    heading, headingTolerance,
    // ⚠️ おすすめ道路の入口に「道に沿った向き」を渡すと、行って戻らず回り込む
    viaHeadings,
    variant: variant || "normal",
    displacement, avoidHighways, avoidTolls, excludeTolls,
    // ⚠️ **フェリーは既定で避ける。** 外すのは `false` を明示されたときだけ
    //    （古いアプリは渡してこない。渡さなければこれまでどおり避ける）
    avoidFerries: avoidFerries !== false,
    // ⚠️ **ETC車載器が無いときだけスマートIC（ETC専用）を外す。** 外すのは `false` を明示されたときだけ
    //    （古いアプリは渡してこない。渡さなければ車載器ありとみなす＝これまでどおり）
    avoidEtcOnly: etc === false,
    // ⚠️ **別の道も一緒に頼む。** 立ち寄り先があると返らない（Valhalla の性質）
    alternates: Number(alternates) || 0,
    arriveOnNearSide, roadNameStyle,
    // ⚠️ **車線数を取るために測る。** かつては通信を減らすため false にしていたが、
    //    「曲がったあとどの車線にいればよいか」を言うのに要る（実機の要望）。
    //    実測で増えるのは誤差のうち（11km: 128→78ms / 82km: 218→178ms・3回平均。
    //    Valhalla は同じコンテナの中なので往復が軽い）
    withRoadClass: true,
    baseUrl: deps.baseUrl,
    restrictionsFor: deps.restrictionsFor,
    // ⚠️ 渡さなければ時間の判断をしない（時間限定の規制も避ける＝避けすぎ側）
    at: at ? new Date(at) : undefined,
    isHoliday: !!isHoliday,
  };
}

async function buildRouteResponse(body, deps = {}) {
  const { from, to, announce, guidance } = body || {};
  const opts = routeOptionsFromBody(body, deps);
  if (!opts) {
    return { status: 400, body: { error: "from / to は [経度, 緯度] で要ります" } };
  }

  let route;
  try {
    // ⚠️ **区間ごとの条件が無ければ、いつもの引き方そのもの**（`routeWithValhallaSegmented` が委ねる）
    route = await routeWithValhallaSegmented(from, to, opts);
  } catch (e) {
    return { status: 500, body: { error: e.message } };
  }
  if (!route || route.error) {
    return { status: 502, body: { error: (route && route.error) || "経路が引けません" } };
  }

  const app = toAppRoute(route);
  // ⚠️ **代替も同じ形にする。** 立ち寄り先があると Valhalla が返さないので空になる
  // ⚠️ **条件に合わない別の道は外す**（`lib/alternateFilter.js`。利用者の判断 2026-10-14）
  const cond = {
    avoidTolls: !!opts.avoidTolls, avoidHighways: !!opts.avoidHighways,
    mixedLegs: hasMixedConditions(opts.legConditions || []),
  };
  const kept = (route.alternates || []).filter((alt) => keepsAlternate(alt, route, cond));
  const dropped = (route.alternates || []).filter((alt) => !keepsAlternate(alt, route, cond));
  let refilled = [];
  try {
    refilled = await refillAlternates(from, to, opts, route, kept, dropped, cond, deps.routeFn);
  } catch (_) {
    // ⚠️ 補えなくても、補う前の候補は返す
  }
  const alternateRoutes = [...kept, ...refilled].map(toAppRoute);

  return {
    status: 200,
    body: {
      route: app,
      //: 別の道（Google のように選ばせるため）。⚠️ 立ち寄り先があるときは空
      alternates: alternateRoutes,
      guidance: guidance === false ? undefined : simulate({ steps: app.steps }, { announce }),
      announce: normalizedAnnounce(announce),
      // ⚠️ **消さないこと。** OSM の ODbL と JARTIC の規約が求めている
      attribution: ATTRIBUTION,
    },
  };
}

/** 外した代替を補うために引き直す回数の上限（1回で Valhalla を1本引くのと同じ手間） */
const ALT_REFILL_ROUNDS = 2;
/** 補った候補が本命・ほかの候補とこれ以上重なっていれば同じ案とみなす（`segmentedRoute` と同じ） */
const ALT_SAME_OVERLAP = 0.95;

/**
 * **条件で外した代替のぶんを補う**（利用者の報告 2026-11-23「新しくなったルート生成で生成してみた 二つしかでてこない」）。
 *
 * ⚠️ Valhalla の代替は2本まで（`service_limits.max_alternates: 2`。3以上を頼んでも2本）。
 *    有料・高速を避ける設定で、そのうち1本が箱根ターンパイク・箱根伊豆連絡線（高速 1.6km）を
 *    通っていて外され、候補が2本になっていた（新座→河津: 本命 215.1km・代替 276.2km）。
 * ⚠️ **外した代替が通った高速・有料の真ん中を通らない点（`avoidPoints`）にして頼み直す。**
 *    塞いだ先でまた別の高速に乗ることがあるので、2回まで（新座→河津は2回目で 221.5km が出た）。
 * ⚠️ **本命は差し替えない。** 塞いだ点が本命の道にかかると本命が変わるので、本命は最初のまま、
 *    頼み直しで出た経路（本命も代替も）を**候補として**だけ使う。本命・ほかの候補と 95% 重なれば同じ案。
 * ⚠️ 立ち寄り先があるとき・区間ごとに条件が違うときはしない（代替は `withLegAlternates` が区間ごとに作る）。
 *    何も外していなければ引き直さない（いつもの速さのまま）。
 */
async function refillAlternates(from, to, opts, main, kept, dropped, cond, routeFn) {
  const want = Math.min(Number(opts.alternates) || 0, 2);
  if (!dropped.length || kept.length >= want || (opts.vias || []).length || cond.mixedLegs) return [];
  const draw = routeFn || routeWithValhallaSegmented;
  const avoid = Array.isArray(opts.avoidPoints) ? opts.avoidPoints.slice() : [];
  const out = [];
  // ⚠️ **比べる相手の線は格子にして測る**（総当たりだと 200km どうしで1回1秒前後。`overlapRatio`）
  const indexes = new Map();
  const indexOf = (r) => { if (!indexes.has(r)) indexes.set(r, indexLine(r.points)); return indexes.get(r); };
  const same = (r, k) => k.points && overlapRatio(r.points, k.points, indexOf(k)) >= ALT_SAME_OVERLAP;
  const isNew = (r) => r && r.points && ![main, ...kept, ...out].some((k) => same(r, k));
  let bad = dropped;
  for (let round = 0; round < ALT_REFILL_ROUNDS && kept.length + out.length < want; round++) {
    const before = avoid.length;
    for (const alt of bad) {
      for (const s of alt.steps || []) {
        const hit = (cond.avoidHighways && s.roadKind === "expressway") || (cond.avoidTolls && s.roadKind === "toll");
        const p = hit && alt.points && alt.points[Math.floor((s.beginIndex + s.endIndex) / 2)];
        if (p && !avoid.some((q) => q[0] === p[0] && q[1] === p[1])) avoid.push(p);
      }
    }
    if (avoid.length === before) break;
    const again = await draw(from, to, { ...opts, avoidPoints: avoid.slice() });
    if (!again || again.error) break;
    bad = [];
    for (const r of [again, ...(again.alternates || [])]) {
      if (!keepsAlternate(r, main, cond)) { bad.push(r); continue; }
      if (kept.length + out.length < want && isNew(r)) out.push(r);
    }
  }
  return out;
}

/**
 * **道筋の違う候補**（アプリの「別の道筋を探す」）。`/v1/route` と同じ体で受け、同じ形の経路を返す。
 *
 * ⚠️ 利用者の判断（2026-09-28）: 押したときだけ探す（最初の候補の表示は今の速さのまま）。
 *    作り方は `admin/lib/corridorAlternates.js`（本命の中ほど〜後半から横へずらした幹線の点を通す）。
 * ⚠️ **立ち寄り先があるときは探さない**（空で返す。区間ごとに道筋を変えると組み合わせが増える）。
 * ⚠️ Valhalla を十数回引く（4本ずつ同時に）。手元で1〜6秒
 * @param deps.routeFn / deps.locateFn 差し替え用（テスト）。渡さなければ本物
 */
async function buildCorridorResponse(body, deps = {}) {
  const { from, to } = body || {};
  const opts = routeOptionsFromBody(body, deps);
  if (!opts) {
    return { status: 400, body: { error: "from / to は [経度, 緯度] で要ります" } };
  }
  if ((opts.vias || []).length) {
    return { status: 200, body: { routes: [], skipped: "stops", attribution: ATTRIBUTION } };
  }
  let out;
  try {
    out = await corridorAlternates(from, to, { ...opts, alternates: 0 }, {
      routeFn: deps.routeFn || routeWithValhallaSegmented,
      locateFn: deps.locateFn || makeLocate(opts.baseUrl || DEFAULT_VALHALLA),
    });
  } catch (e) {
    return { status: 500, body: { error: e.message } };
  }
  if (!out.main || out.main.error) {
    return { status: 502, body: { error: (out.main && out.main.error) || "経路が引けません" } };
  }
  return {
    status: 200,
    body: {
      // ⚠️ `/v1/route` の `route` と同じ形（アプリは同じ読み方で候補にする）
      routes: out.alternates.map((a) => toAppRoute(a.route)),
      tried: out.tried,
      // ⚠️ **消さないこと。** OSM の ODbL と JARTIC の規約が求めている
      attribution: ATTRIBUTION,
    },
  };
}

module.exports = { buildRouteResponse, buildCorridorResponse, routeOptionsFromBody, refillAlternates, ALT_REFILL_ROUNDS };
