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
const { encode: encodePolyline, decode: decodePolyline } = require("../../admin/lib/polyline");
const { toAppManeuver } = require("../../admin/lib/navManeuver");
const { corridorAlternates, makeLocate } = require("../../admin/lib/corridorAlternates");
const { makeDraft } = require("../../admin/lib/corridorDrafts");
const { refillAlternates: refillShared, REFILL_ROUNDS: ALT_REFILL_ROUNDS } = require("../../admin/lib/alternateRefill");
const { BASE: DEFAULT_VALHALLA } = require("../../admin/lib/valhallaRoute");
const tollSaver = require("../../admin/lib/tollSaver");
const freeExpressway = require("../../admin/lib/freeExpressway");
const uTurnFree = require("../../admin/lib/uTurnFree");
const { readingsForRoute } = require("../../admin/lib/spokenReadings");
const { signalTimeOf } = require("../../admin/lib/signalTime");
const { alignSapa } = require("../../admin/lib/sapaStops");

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
function toAppRoute(route, body) {
  // ⚠️ **信号で止まる時間は、頼まれたときだけ足す**（`signalTime: true`。次の版のアプリと Web が送る）。
  //    2.7.2 までのアプリは「計画の速さが時速30km 以上の道」でだけ渋滞を見張る（`NavJamDetector.minPlannedKmh`）。
  //    足した時間をそのまま渡すと、街なかで見張れる所が97%から34%に減る（全国11本・2026-12-28）
  // ⚠️ **本命・ほかの案・「お得に」のどれにも足すこと。** 片方だけだと、信号の多い下道が高速より早く見える
  const signals = body && body.signalTime === true ? signalTimeOf(route) : null;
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
    // ⚠️ **信号で止まる時間を足した所要時間**（1か所12秒・`admin/lib/signalTime.js`・利用者の判断 2026-12-28）。
    //    `signalSeconds` はその内数。**走っているあいだの速さが要るときは引くこと**
    //    （アプリの `NavStep.movingSeconds`。渋滞の見張り・声の長さの見積もり）。古いアプリは読まない
    durationSeconds: step.durationSeconds + (signals ? signals.stepSeconds[i] : 0),
    signalSeconds: signals ? signals.stepSeconds[i] : 0,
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
    // ⚠️ **直進のまま道の名前が変わる所**（{meters: 指示の始まりから, spokenRoad, roadName}）。
    //    アプリは手前で「この先、直進で富士川街道に入ります」と言う（利用者の要望 2026-12-28）。古いアプリは読まない
    roadChanges: Array.isArray(step.roadChanges)
      ? step.roadChanges.filter((c) => Number.isFinite(c.meters) && c.spokenRoad)
        .map((c) => ({ meters: c.meters, spokenRoad: c.spokenRoad, roadName: c.roadName || null }))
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
    // ⚠️ **高速のうち有料の分**（`expresswayMeters` の内数）。0 なら無料の自動車専用道（箱根新道など）。
    //    アプリ・Web は「高速」と「有料」の札を両方出す。古いアプリは読まない
    tollExpresswayMeters: step.tollExpresswayMeters,
    beginIndex: step.beginIndex,
    endIndex: step.endIndex,
    // ⚠️ **番号で決めないこと。** 最後の1つだけを終点にすると、途中の
    //    立ち寄り先が「着いた」にならず、アプリが何も言わない（実機で報告）。
    //    区間の切れ目は `valhallaRoute.js` が印を付けている
    isLegEnd: step.isLegEnd === true || i === route.steps.length - 1,
  }));

  return {
        totalDistanceMeters: route.lengthMeters,
        totalDurationSeconds: route.durationSeconds + (signals ? signals.totalSeconds : 0),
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
        // ⚠️ **平日の朝夕に混みやすい区間**（道路交通センサス・`admin/lib/censusTraffic.js`・設計書 1.3 段階A）。
        //    `begin`/`end` は線の番号。避けない。古いアプリは読まない
        //    ⚠️ 朝夕の速さは信号で止まる時間も入れて測ってあるので、所要時間に足した信号の分は引く
        jamSpans: (route.jamSpans || []).map((sp, i) => ({
          begin: sp.begin, end: sp.end, meters: sp.meters, konz: sp.konz, peakKmh: sp.peakKmh,
          extraSeconds: Math.max(0, (sp.peakSeconds || 0) - (sp.normalSeconds || 0) - (signals ? signals.jamSeconds[i] : 0)),
        })),
        // ⚠️ **細い区間**（車道 5.5m 未満の国道・主要地方道・センサス・設計書 app repo `docs/census-narrow-winter-plan.md` 4.1）。
        //    `begin`/`end` は線の番号。`widthM` は塊の中の車道幅員の最小（分からなければ null）。避けない。古いアプリは読まない
        narrowSpans: (route.narrowSpans || []).map((sp) => ({
          begin: sp.begin, end: sp.end, meters: sp.meters, widthM: sp.widthM == null ? null : sp.widthM,
        })),
        // ⚠️ **名前の読み仮名**（{ 名前: 読み }・OSM の name:ja-Hira・`admin/lib/spokenReadings.js`・
        //    設計書 app repo `docs/nav-spoken-reading-plan.md`）。アプリは読み上げる文だけ仮名にする（画面は漢字のまま）。
        //    読みの分かった名前だけ・古いアプリは読まない
        readings: readingsForRoute(route.steps, route.points),
        // ⚠️ **高速料金の目安**（軽自動車等＝二輪・`admin/lib/tollFee.js`・設計書 app repo `docs/toll-route-plan.md` 段階1）。
        //    場面ごと（現金・ETC・休日割引・二輪車定率割引）の料金と、走る日で選ぶための暦。有料を通らなければ null。
        //    古いアプリは読まない
        tollFee: route.tollFee || null,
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
          legConditions, avoidPoints, fromExpressway } = body || {};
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
    // ⚠️ **高速を走っていると分かっているときの引き直し**（アプリが送る）。並ぶ一般道から始めない（`lib/uTurnFree.js`）
    fromExpressway: fromExpressway === true,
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
  const { announce, guidance } = body || {};
  const asked = routeOptionsFromBody(body, deps);
  if (!asked) {
    return { status: 400, body: { error: "from / to は [経度, 緯度] で要ります" } };
  }
  // ⚠️ **上り・下りの両方がある1つの敷地の SA/PA（岡崎SA など）は、寄れる側の駐車場に合わせる**
  //    （`admin/lib/sapaStops.js`・利用者の報告 2026-12-30）。そういう立ち寄り先が無ければ何も引かない
  //    ⚠️ ナビの引き直しで、出発点がその敷地の中のときも同じ（休んでいるあいだに反対側の駐車場から引かない）
  const rejoin = uTurnFree.sanitizeRejoin(body.rejoin);
  const { from, to, opts, moved: sapaMoves } = await alignSapa(body.from, body.to, asked, rejoin, { fetch: deps.sapaFetch });

  // **無料の自動車専用道を通る案**（`admin/lib/freeExpressway.js`・利用者の判断 2026-12-29）。頼まれたとき
  // （`freeExpressway: true`）だけ。⚠️ 探すのは本命を知らなくてもできるので、本命と同時に引いて待ち時間を減らす
  const drawFree = deps.routeFn || routeWithValhallaSegmented;
  const mixedLegs = hasMixedConditions(opts.legConditions || []);
  const searchingFree = body.freeExpressway === true && freeExpressway.applies(opts, { mixedLegs })
    ? freeExpressway.search(from, to, opts, drawFree).catch(() => []) : null;

  let route, rejoinIndex = null;
  try {
    // ⚠️ **区間ごとの条件が無ければ、いつもの引き方そのもの**（`routeWithValhallaSegmented` が委ねる）
    // ⚠️ **ナビの引き直し（向き `heading` つき）では、Uターンさせない道を選ぶ**（`admin/lib/uTurnFree.js`）。
    //    `rejoin` は元の経路に繋ぐ所の候補。古いアプリは送ってこない
    ({ route, rejoinIndex } = await uTurnFree.drawForReroute(from, to, opts, routeWithValhallaSegmented,
                                                             { rejoin }));
  } catch (e) {
    return { status: 500, body: { error: e.message } };
  }
  if (!route || route.error) {
    return { status: 502, body: { error: (route && route.error) || "経路が引けません" } };
  }

  // ⚠️ 動かした SA/PA は、ほかのずらした点と同じ項目でアプリに知らせる（印を実際に寄る場所へ動かす）。
  //    ⚠️ 別の道・「お得に」の案にも入れる（同じ点を通る）
  const withSapaMoves = (r) => (sapaMoves.length ? { ...r, movedVias: [...sapaMoves, ...(r.movedVias || [])] } : r);
  const app = withSapaMoves(toAppRoute(route, body));
  // ⚠️ **代替も同じ形にする。** 立ち寄り先があると Valhalla が返さないので空になる
  // ⚠️ **条件に合わない別の道は外す**（`lib/alternateFilter.js`。利用者の判断 2026-10-14）
  const cond = {
    avoidTolls: !!opts.avoidTolls, avoidHighways: !!opts.avoidHighways,
    mixedLegs,
  };
  const kept = (route.alternates || []).filter((alt) => keepsAlternate(alt, route, cond));
  const dropped = (route.alternates || []).filter((alt) => !keepsAlternate(alt, route, cond));
  let refilled = [];
  try {
    refilled = await refillAlternates(from, to, opts, route, kept, dropped, cond, deps.routeFn);
  } catch (_) {
    // ⚠️ 補えなくても、補う前の候補は返す
  }
  const alternateRoutes = [...kept, ...refilled].map((r) => withSapaMoves(toAppRoute(r, body)));

  // **いいとこ取り**（高速と下道を混ぜて料金を少なくする・`admin/lib/tollSaver.js`・設計書 app repo
  // `docs/toll-route-plan.md` 7章・15章）。頼まれたとき（`tollSaver: true`）だけ。高速を使う条件の経路が前提
  // ⚠️ 作れなくても経路は返す（いいとこ取りは空）
  let saver;
  if (body.tollSaver === true) {
    saver = [];
    if (!opts.avoidTolls && !opts.avoidHighways) {
      try {
        const plans = await tollSaver.suggest(from, to, opts, route, { route: deps.routeFn || routeWithValhallaSegmented });
        saver = plans.map((p) => ({ lambdas: p.lams, legs: p.legs, plan: p.plan, route: withSapaMoves(toAppRoute(p.route, body)) }));
      } catch (_) {
        saver = [];
      }
    }
  }

  // ⚠️ 作れなくても経路は返す（null）。`alternates` には入れない——「高速を避ける」の別の道に高速は混ぜない決まり
  //    （`alternateFilter.js`・2026-10-14）。アプリは札を付けた別の候補として並べる
  let free;
  if (body.freeExpressway === true) {
    free = null;
    if (searchingFree) {
      try {
        const p = await freeExpressway.pick(from, to, opts, route, await searchingFree, drawFree, { roadNames: deps.roadNames });
        if (p) free = { ...p, route: withSapaMoves(toAppRoute(p.route, body)) };
      } catch (_) {
        free = null;
      }
    }
  }

  return {
    status: 200,
    body: {
      route: app,
      //: 元の経路のどこに繋いだか（`rejoin` の番号）。繋ぐ所を頼まれたときだけ
      ...(rejoinIndex != null ? { rejoinIndex } : {}),
      //: いいとこ取りの案（`tollSaver: true` のときだけ）。lambdas は「1時間縮めるのに払ってよい円」の答えが同じだったもの
      ...(saver ? { tollSaver: saver } : {}),
      //: 無料の自動車専用道を通る案（`freeExpressway: true` のときだけ。無ければ null）。`plan` は `tollSaver` の案と同じ形
      ...(free !== undefined ? { freeExpressway: free } : {}),
      //: 別の道（Google のように選ばせるため）。⚠️ 立ち寄り先があるときは空
      alternates: alternateRoutes,
      guidance: guidance === false ? undefined : simulate({ steps: app.steps }, { announce }),
      announce: normalizedAnnounce(announce),
      // ⚠️ **消さないこと。** OSM の ODbL と JARTIC の規約が求めている
      attribution: ATTRIBUTION,
    },
  };
}

/**
 * **条件で外した代替のぶんを補う**（経路全体。中身は `admin/lib/alternateRefill.js`）。
 * ⚠️ 立ち寄り先があるとき・区間ごとに条件が違うときはしない（立ち寄り先の区間ごとは `withLegAlternates` が補う）
 */
async function refillAlternates(from, to, opts, main, kept, dropped, cond, routeFn) {
  if (cond.mixedLegs) return [];
  return refillShared({
    from, to, opts, main, kept, dropped, want: opts.alternates,
    keeps: (r) => keepsAlternate(r, main, cond),
    draw: routeFn || routeWithValhallaSegmented,
  });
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
/**
 * 「ほかの道を探す」の回と、もう出ている道（利用者の判断 2026-11-24。`corridorAlternates.ROUNDS`）。
 * ⚠️ `shown` は5桁の線（アプリの候補の線）。多すぎ・長すぎは切る（数えるのに Valhalla は使わないが CPU は使う）
 */
function corridorMoreFromBody(body) {
  const round = Number.isInteger(body && body.round) && body.round >= 0 ? Math.min(body.round, 10) : 0;
  const shown = (Array.isArray(body && body.shown) ? body.shown : [])
    .filter((s) => typeof s === "string" && s.length > 0 && s.length <= 200_000)
    .slice(0, MAX_SHOWN_ROUTES)
    .map((s) => { try { return decodePolyline(s); } catch (e) { return null; } })
    .filter((p) => Array.isArray(p) && p.length >= 2);
  return { round, shown };
}
/** 「ほかの道を探す」で受け取る、もう出ている道の上限 */
const MAX_SHOWN_ROUTES = 12;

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
      // ⚠️ 差し替えた `routeFn`（検査）では、下書きの元になる頼み方が届かないので使われない
      draftFn: deps.draftFn || makeDraft(opts.baseUrl || DEFAULT_VALHALLA),
    }, corridorMoreFromBody(body));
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
      routes: out.alternates.map((a) => toAppRoute(a.route, body)),
      tried: out.tried,
      // ⚠️ **次に「ほかの道を探す」で頼む回**（null ならもう探せない。アプリはボタンを消す）。
      //    古いアプリは読まない（1回だけ押せる今までのまま）
      round: out.round,
      nextRound: out.nextRound,
      // ⚠️ **消さないこと。** OSM の ODbL と JARTIC の規約が求めている
      attribution: ATTRIBUTION,
    },
  };
}

module.exports = { buildRouteResponse, buildCorridorResponse, routeOptionsFromBody, refillAlternates, ALT_REFILL_ROUNDS };
