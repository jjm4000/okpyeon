/**
 * Okpyeon: deconjugation generator (SPEC "Deconjugation" addendum).
 *
 * Measured by test/deconjugate.test.mjs over the Wiktionary conjugation
 * tables (recall 99.90%) and the words.json hangul keys (2.74% of them
 * deconjugate).
 *
 * deconjugate(surface) maps an inflected verb or adjective form to the
 * lemmas it could come from: 먹었어 to 먹다, 사는 to 살다 and 사다. It is
 * GENEROUS BY DESIGN and the dictionary is the gate (the romanized search
 * v2 principle): the caller keeps only candidates that native.json holds
 * as a verb or adjective headword. Nothing here consults data, so a
 * candidate is only ever a proposal.
 *
 * Two stages:
 *
 *   1. Ending stripping under the layer grammar [요] FINAL [TENSE]{0,2}
 *      [HON] stem. 셨어요 is 시 + 었 + 어요, so it strips as 요, then 어요,
 *      then 었, then 시. The bare form is also tried as a stem so a fused
 *      infinitive with no visible ending (지칭해) restores. Jamo-initial
 *      endings (ㄴ다 ㄹ까 ㅂ니다 ㅁ) match as the coda of the preceding
 *      syllable: 간다 is 가 + ㄴ다.
 *   2. Stem restoration on the syllable the stripping leaves: fused past
 *      (갔 is 가 + 았), fused vowels (봐 is 보 + 아), the irregular stems
 *      (더워 is 덥 + 어, 몰라 is 모르 + 아, 들어 is 듣 + 어), ㄹ-drop (사는 is
 *      살 + 는). Each restoration carries a cost, and each applies only
 *      where the phonology allows it, which is what keeps 전화 from
 *      becoming 접다 and 미안 from becoming 밀다.
 *
 * Output: candidate lemma strings ending in 다, deduplicated, never the
 * surface itself, ordered by restoration cost, then by how much of the
 * surface the reading explains as endings, then by generation order,
 * truncated to DECONJUGATE_CAP.
 * Empty for input under two syllables (one, when the caller passes
 * { minSyllables: 1 }) or containing anything that is not a precomposed
 * hangul syllable.
 *
 * Exported surface: deconjugate, DECONJUGATE_CAP, conjugatedReadings (each
 * lemma with its ending), endingCost (how rare that ending is),
 * endsVerbOnly, endsAdjectiveOnly, infinitiveLemmas (the -어 form a helper
 * verb follows). No chrome.* usage, no data files, no imports.
 */

// ------------------------------------------------------------------ jamo

const SBASE = 0xac00;
const SLAST = 0xd7a3;

const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const JONG = ["", "ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄹ", "ㄺ", "ㄻ",
  "ㄼ", "ㄽ", "ㄾ", "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ",
  "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];

function isSyllable(ch) {
  const cp = ch.codePointAt(0);
  return cp >= SBASE && cp <= SLAST;
}

/** '갔' -> ['ㄱ', 'ㅏ', 'ㅆ']. The caller guarantees a syllable. */
function dec(ch) {
  const o = ch.codePointAt(0) - SBASE;
  return [CHO[Math.floor(o / 588)], JUNG[Math.floor((o % 588) / 28)], JONG[o % 28]];
}

/** ['ㄱ', 'ㅏ', ''] -> '가'. */
function comp(l, v, t) {
  return String.fromCodePoint(SBASE + CHO.indexOf(l) * 588 + JUNG.indexOf(v) * 28 + JONG.indexOf(t));
}

// ------------------------------------------------------------------ endings

// The full inventory, as the SPEC lists it: sentence enders, tense and
// honorific infixes, connectives, adnominal and nominal endings, the
// imperatives, and the bare 요 서 야 도 that follow a fused vowel (해요 가서
// 해야). Dialect alternatives (허다, 카다 for 하다) are deliberately absent.
const ENDINGS_RAW = `
습니다 습니까 ㅂ니다 ㅂ니까 습디다 읍시다 ㅂ시다 세요 셔요 십시오 읍시오 ㅂ시오 으십시오 으세요 으셔요
어요 아요 여요 에요 예요 어 아 여 었 았 였 겠 어서 아서 여서 어야 아야 여야 어도 아도 여도
어라 아라 여라 으라 라 거라 너라 자 잖아 잖아요 지 지요 죠 지만 네 네요 군요 구나 는군요 는구나 는군
고 고요 구요 고서 면 으면 면서 으면서 며 으며 니 으니 니까 으니까 려고 으려고 러 으러 게 든
든지 거나 다가 다 다고 는다 ㄴ다 는다고 ㄴ다고 는데 은데 ㄴ데 던데 는 은 ㄴ 을 ㄹ 던
을까 ㄹ까 을까요 ㄹ까요 을게 ㄹ게 을게요 ㄹ게요 을래 ㄹ래 을래요 ㄹ래요 을수록 ㄹ수록
는지 은지 ㄴ지 을지 ㄹ지 는가 은가 ㄴ가 기 음 ㅁ 나 나요 냐 느냐 으냐 소 오 우 구려 십니다 십니까
시 으시 셨 으셨 세 으세 셔 으셔 려 으려 려면 으려면 더라 더군 더니 던지 대 다면
다면서 냐고 자고 라고 으라고 다구 냐구 자구 라구 요 서 야 도
거든 도록 느라 느라고 길래 자마자 더라도 든가 던가 던데 소서 으소서 구만 는구만
더라고 더라구 으려다 려다가 으려다가 려는 으려는 려던 으려던
다는 ㄴ다는 는다는 단다 ㄴ단다 는단다 다니 ㄴ다니 는다니 다니까 ㄴ다니까 는다니까
다네 ㄴ다네 는다네 다며 ㄴ다며 는다며 ㄴ다면 는다면 ㄴ다면서 는다면서 다던데 ㄴ다던데 는다던데
답니다 ㄴ답니다 는답니다 ㄴ대 는대 ㄴ다구 는다구 는걸 은걸 ㄴ걸 ㄹ걸 을걸 ㄹ께 을께
ㄹ지도 을지도 ㄹ까봐 을까봐 나봐 나보네 나보군
지도 지는 지를 지가 지조차 렴 으렴 마 으마 더구나
야지 어야지 아야지 여야지 야죠 어야죠 아야죠 여야죠 야만 어야만 아야만 여야만
야겠 어야겠 아야겠 여야겠
건대 자꾸나 옵니다 옵니까 옵소서
`.split(/\s+/).filter(Boolean);

// What someone said, asked or proposed goes on as a quotation does: 하라는,
// 가자니까, 하냐면서. (다는 and the like, met far more, are listed above.)
const QUOTING_ENDINGS = [
  ...["라", "으라", "자", "냐"].flatMap((said) => ["는", "니", "니까", "네", "며", "면", "면서", "던데"].map((rest) => said + rest)),
  ...["다", "ㄴ다", "는다", "라", "으라", "자", "냐"].flatMap((said) => ["는데", "든지", "든가"].map((rest) => said + rest)),
];

// The endings speech contracts to one syllable: 지는 is 진 (싶진 않아), 기는
// 긴, 다는 단, 라는 란, 고는 곤, 지를 질, 기를 길, and the bare exclamation 군. Each is
// also an ordinary last syllable (가진 is 가지다's, not 가다 + 지는), so they
// are read only on request, when the full inventory explained nothing.
const CONTRACTED_ENDINGS = ["진", "긴", "단", "란", "으란", "곤", "질", "길", "군"];
export const isContraction = (ending) => CONTRACTED_ENDINGS.includes(ending);

// The endings of print, of old books and of solemn speech: 있으나, 하므로,
// 크도다, 있사옵니다. They are what the standard dictionary lists (우리말샘, 어미)
// and the inventory above lacks, but for those that are met as the end of some
// other word nearly every time (-리, -람, -ㄴ고, -ㄹ시). They too are read only
// when nothing else explains the run: 자라나 is 자라다's and not 자다 + 라나.
const words = (list) => list.split(/\s+/).filter(Boolean);
const COMMON_IN_PRINT = words("고자 듯 듯이 게끔 다시피 지마는 다간 다가는 으나 므로 으므로");
const LATER_ENDINGS = [...COMMON_IN_PRINT, ...words(`
고저 고야 고말고 거늘 거니 거니와 거들랑 거드면 걸랑 건만 건마는 게나 게시리 기로서니 기로니 기로선들 다마다 되 도다 지만서도 데요
느냐고 느뇨 느니 느니라 느니만 느니만큼 느니만치 는고 는구먼 는구려 는구료 는감 는담 는도다 는바 는뎁쇼 는지고 는지라
노라 노라고 노라니 노라니까 노라면 노니 나니 나이다 나이까 누만 누먼 구먼 구료
더냐 더뇨 더니라 더니마는 더니만 더니이다 더이다 더이까 더라나 더라니 더라니까 더라며 더라면 더라면서 더라손 더라지 더람
더구려 더구료 더구만 더구먼 던감 던걸 던고 던들 던바
습죠 습지요 습네 습디까 소이다 소이까 사옵니다 사옵니까 사옵나이다 사옵나이까 사옵디다 사오니 사오나 사오니까 사오리까 사오리다 사오이다
어다 아다 어다가 아다가 여다가 ㅂ디다 ㅂ디까 ㅂ쇼 읍쇼 ㅂ시사 읍시사 ㅂ죠 ㅂ지요 ㅂ네 ㅁ세 음세 으매 으리 으리니 으리오
은즉 은즉슨 은지라 은뎁쇼 은들 은바 은지고 은고 은감 ㄴ즉 ㄴ즉슨 ㄴ지라 ㄴ뎁쇼 ㄴ바
라도 라서 라야 라야만 라오 로다 로되 로군 로구나 로구만 로구먼 로구려 로세 로고 올시다
`),
// 하랴 and 먹으랴.
...words(`랴 랴마는 리라 리로다 리까 리니라 리만큼 리만치 려거든 려나 려니 려니와 려든 려무나 려마 련만 련마는 렵니다 렵니까 렷다
냐고 뇨 니라 니라고 니깐 니까는 니만큼 니만치 나마 라느니 라나 라지 란다 랍니다 랍니까 랍시고
오니 오나 오니까 오이다 오리까 오리다 오리이다 오리이까 옵나이다 옵나이까 옵디다 옵디까 십사 십시다 사이다`).flatMap((e) => [e, "으" + e]),
// 할지라도 and 먹을지라도.
...words(`지라도 지언정 지니 지니라 지어다 지라 지며 지로다 진대 진대는 진댄 진저 망정 뿐더러 세라 쏘냐 쏜가 손가 소냐
는지 런지 런가 꼬 작시면 라치면 깝쇼 려고 려면 려야 라고 라면 거나 꺼나`).flatMap((e) => ["ㄹ" + e, "을" + e]),
// 있다더라, 한다더라 and 먹는다더라.
...words("다나 다느니 다더라 다마는 다만 다손 다오 다지 답시고 답니까 댄다").flatMap((e) => [e, "ㄴ" + e, "는" + e])];
/** What only 아니다 and the copula take: 아니라도, 이로다. 몰라도 is 모르다's. */
const OF_THE_COPULA = new Set(words("라도 라서 라야 라야만 라오 로다 로되 로군 로구나 로구만 로구먼 로구려 로세 로고 올시다"));

// Longest first so 습니다 is tried before 다. Array.prototype.sort is stable,
// so endings of one length keep their listed order; that order only ever
// decides ties between candidates of equal cost.
const longestFirst = (endings) => [...new Set(endings)].sort((a, b) => b.length - a.length);
const ENDINGS = longestFirst([...ENDINGS_RAW, ...QUOTING_ENDINGS]);

// How much rarer an ending is than 는, 고 or 지, in powers of two, measured on
// the subtitle list. What is left of a noun and its particles is often a rare
// one: 지구만 as 지다 + 구만, 도시는 as 돌다 + 시 + 는, 사진 as 사다 + 지는.
const RARE_ENDINGS = new Set([...CONTRACTED_ENDINGS, ...QUOTING_ENDINGS, ...LATER_ENDINGS.filter((e) => !COMMON_IN_PRINT.includes(e) && !ENDINGS_RAW.includes(e)), "구만", "는구만", "려", "으려", "려는", "으려는",
  "고서", "소", "소서", "으소서", "오", "우", "구려", "대", "ㄴ대", "ㅁ", "음", "여", "여서", "여도", "여야",
  "지도", "지는", "지를", "지가", "지조차", "렴", "으렴", "마", "으마", "더구나",
  "건대", "자꾸나", "옵니다", "옵니까", "옵소서"]);
const NOMINAL = new Set(["기", "음", "ㅁ"]);
const isOpenI = (ch) => isSyllable(ch) && dec(ch)[1] === "ㅣ" && dec(ch)[2] === "";
const UNCOMMON_ENDINGS = new Set(["기", "자", "나", "ㄴ지", "ㄹ지", "ㄴ가", "ㄴ데", "도", "어도", "아도",
  "라", "러", "라고", "으라고", "라구", "자고", "자구"]);

/**
 * True for an ending that no adjective takes: 그럴게 and 그런다 are 그러다's,
 * where 그럴 may be 그렇다's too. 있다 and 없다 take 는 as verbs do.
 */
export function endsVerbOnly(ending, lemma) {
  return /^(을|ㄹ)(게|께|래)요?$|^(는|ㄴ)(다|대)|^(으?려|으?러$|자|느)/.test(ending) ||
    (ending === "는" && !/[있없]다$/.test(lemma));
}

/** True for the ending of a question that no verb takes: 안가 is 안 + 가다, for 알다 asks 아는가. */
export const endsAdjectiveOnly = (ending) => /^(ㄴ|은)가요?$/.test(ending);

/** What an ending, as conjugatedReadings names it, takes off the weight of its verb `lemma`. */
export function endingCost(ending, lemma) {
  // 지다 makes 졌어. 지었어 is 짓다's.
  if (/^[어었]/.test(ending) && lemma && isOpenI(lemma[lemma.length - 2])) return 3;
  // 주심 is 主審 before it is 주시다's.
  if (/^으?시ㅁ$/.test(ending)) return 13;
  // An honorific, 세요 aside.
  if (/^으?[시십셨셔세]/.test(ending) && !/^으?세요$/.test(ending)) return 6;
  const plain = ending.endsWith("요") && ending !== "요" ? ending.slice(0, -1) : ending;
  if (RARE_ENDINGS.has(plain)) return 6;
  // 요 after a connective (이렇게요) is as rare as an uncommon ending.
  return UNCOMMON_ENDINGS.has(plain) || (plain !== ending && /[게서면]$/.test(plain)) ? 3 : 0;
}

// Jamo that open a jamo-initial ending (ㄴ다, ㄹ까, ㅂ니다, ㅁ).
const JAMO = "ㄴㄹㅁㅂ";

// The layers. TENSE infixes may stack twice (했었 is 하 + 였 + 었); the
// honorific sits nearest the stem. The four bare honorific spellings are
// only ever infixes; 으셔 으세 셔 세 double as finals (하셔, 하세).
// 야겠 is the obligation of 해야겠어, 먹어야겠다: 어야 + 겠, stripped as one.
const TENSE = ["었", "았", "였", "겠", "야겠", "어야겠", "아야겠", "여야겠"];
const HON = ["으셨", "으셔", "으시", "으세", "셨", "셔", "시", "세"];
const HON_ONLY = new Set(["으셨", "으시", "셨", "시"]);
const FINAL = byLastSyllable(ENDINGS.filter((e) => !TENSE.includes(e) && !HON_ONLY.has(e)));
const RARE_FINAL = byLastSyllable(longestFirst([...CONTRACTED_ENDINGS, ...LATER_ENDINGS]));

/** The endings by their last syllable, each list in order, so a form is tried against the few it can have. ㄴ, ㄹ and ㅁ are in every list. */
function byLastSyllable(endings) {
  const lists = new Map();
  for (const last of endings.map((e) => e[e.length - 1]).concat("")) {
    if (!lists.has(last)) lists.set(last, endings.filter((e) => e[e.length - 1] === last || (e.length === 1 && "ㄴㄹㅁ".includes(e))));
  }
  return (form) => lists.get(form[form.length - 1]) || lists.get("");
}

// The vowels an -어 form's open last syllable can carry: 가 먹어 보여 도와 줘
// 해 돼 세 (the stem's own vowel, or the one the ending fused into).
const INFINITIVE_VOWELS = "ㅏㅓㅕㅘㅝㅐㅙㅔㅒ";
// The endings that follow an -어 form (가서, 해야지, 봐도), and no others do: a
// fused or irregular -어 form in front of anything else is no verb form, so
// 해소 is not 하다 + 소 and 피해는 not 피하다 + 는.
const AFTER_INFINITIVE = new Set(["서", "야", "도", "야지", "야죠", "야만", "야겠"]);
const TAKES_INFINITIVE = new Set([...AFTER_INFINITIVE, "요", "라", "다", "다가"]);

/**
 * The 여 endings are 하다's alone (하여, 하였다): 죽여 is 죽이다, never 죽다 +
 * 여. 아니였어, how 아니었어 is often typed, passes too. And 군 as an exclamation follows a closed syllable (있군, 좋군); 누군 is
 * 누구 + 는.
 */
function stemAllows(stem, e) {
  // The bare 서, 야, 도 and 요 follow an -어 form (가서, 해야, 봐도, 가요): 보도 and
  // 하도 are no forms of 보다 and 하다. 아니야 is the one stem that takes one,
  // and 되서 and 뵈요 are how 돼서 and 봬요 are often typed.
  if (AFTER_INFINITIVE.has(e) || e === "요") {
    const [, v, t] = dec(stem[stem.length - 1]);
    return stem === "아니" || /[되뵈]$/.test(stem) ||
      (t === "" && INFINITIVE_VOWELS.includes(v) && !stem.endsWith("하"));
  }
  // 이에요 belongs to the copula: 아니에요, never 노래예요 as 노랗다's.
  if (e === "에요" || e === "예요") return stem === "아니";
  // After a consonant these take 으: 입으니까, never 입니까.
  if (/^(니까|면|며|러|려|시|셨|세|셔|십|므로|랴|리[라로까니만]|련|렵|렷|오[니나이리]|옵[나디]|사이다)/.test(e)) {
    const coda = dec(stem[stem.length - 1])[2];
    if (coda !== "" && coda !== "ㄹ") return false;
  }
  // 아 follows ㅏ, ㅑ and ㅗ alone: 치아 (teeth) is not 치다's, which is 쳐.
  if (e[0] === "아" || e[0] === "았") return "ㅏㅑㅗ".includes(dec(stem[stem.length - 1])[1]);
  if (e[0] === "여" || e[0] === "였") return stem.endsWith("하") || stem === "아니";
  // The promise 주마 (해주마), which hardly any other verb makes: 오마 is a name.
  if (e === "마") return stem.endsWith("주");
  if (e === "군") return dec(stem[stem.length - 1])[2] !== "";
  if (OF_THE_COPULA.has(e)) return stem === "아니" || stem === "이";
  return true;
}

/** True when ending `e` starts with a syllable whose initial is ㅇ (으면, 어). */
function vowelInitial(e) {
  return Boolean(e) && isSyllable(e[0]) && dec(e[0])[0] === "ㅇ";
}

/**
 * The stem left when ending `e` is taken off form `f`, or null. A
 * jamo-initial ending matches its jamo as the coda of the last syllable
 * before its syllabic tail: 압니다 minus ㅂ니다 is 아 (the ㅂ came off 압).
 * A stem is never emptied.
 */
function stripOne(f, e) {
  if (JAMO.includes(e[0])) {
    const tail = e.slice(1);
    if (tail && !f.endsWith(tail)) return null;
    const base = tail ? f.slice(0, f.length - tail.length) : f;
    if (base.length < 1 || !isSyllable(base[base.length - 1])) return null;
    const [l, v, t] = dec(base[base.length - 1]);
    if (t !== e[0]) return null;
    return base.slice(0, -1) + comp(l, v, "");
  }
  if (!f.endsWith(e) || f.length <= e.length) return null;
  const stem = f.slice(0, -e.length);
  return stemAllows(stem, e) ? stem : null;
}

// ------------------------------------------------------------------ stems

// Irregular classes are closed, and Wiktionary's conjugation tables name
// their members, so a restoration that would invent an irregular verb is
// refused by the restored stem's last syllable: 밀어 is 밀다, never 믿다 (믿어
// keeps its ㄷ); 씨와 is 씨 + 와, never 씹다; 낼 is 내다, never 넣다 or 낳다.
// A syllable both kinds use (걷 묻, 굽 곱 줍, 짓) is in neither list. 닫 is
// regular but for 깨닫다, which is told apart where the list is asked.
const REGULAR_D = new Set([..."닫뜯굳받믿얻쏟곧뻗돋"]);
const REGULAR_B = new Set([..."잡씹입접뽑집좁업"]);
const REGULAR_S = new Set([..."빗웃씻벗앗솟뭇뺏"]);
const REGULAR_H = new Set([..."낳닿빻찧땋좋놓넣쌓"]);
// The stems in 르 that only drop the ㅡ: 따라, 치러, 들러, 우러러, 다다라. Any
// other doubles the ㄹ, so 가라 is not 가르다's, which is 갈라.
const REGULAR_REU = /(따|치|들|우러|다다)$/;

/**
 * Candidate stems for the material left before `ending` (null for the bare
 * form), as a Map of stem to restoration cost. The stem as it stands costs
 * 0; a fused past 1; a fused vowel or an irregular after a fused past 2.
 * Each rule reverses one piece of phonology and applies only where the
 * remaining syllable and the ending allow it.
 */
function restoreStems(stem, ending) {
  const out = new Map();
  const put = (s, cost) => {
    if (s && (!out.has(s) || out.get(s) > cost)) out.set(s, cost);
  };
  if (!stem) return out;
  const last = stem[stem.length - 1];
  if (!isSyllable(last)) return out;
  let [l, v, t] = dec(last);
  // An ㄹ stem never takes the 으 of 은, 을, 으면: 말을 is the noun 말 with a
  // particle, not 말다's (that is 말), and 들은 is 듣다's, restored below.
  // Nor does an open ㅏ stem keep the 아 apart: 자아 (the self) is not 자다's 자.
  const apart = (t === "ㄹ" || t === "" ? "으은을음" : "") + (t === "" && v === "ㅏ" ? "아았" : "");
  if (!(ending && apart.includes(ending[0]))) put(stem, 0);
  const head = stem.slice(0, -1);
  const add = (l2, v2, t2, cost) => put(head + comp(l2, v2, t2), cost);
  // The three restorations that put back a dropped consonant, each refused
  // for the stems that never drop it.
  const addH = (l2, v2, cost) => {
    if (!REGULAR_H.has(comp(l2, v2, "ㅎ"))) add(l2, v2, "ㅎ", cost);
  };
  const putB = (cost) => {
    const syllable = comp(headSyl[0], headSyl[1], "ㅂ");
    if (!REGULAR_B.has(syllable)) put(head.slice(0, -1) + syllable, cost);
  };
  const putS = (before, l2, v2, cost) => {
    const syllable = comp(l2, v2, "ㅅ");
    if (!REGULAR_S.has(syllable)) put(before + syllable, cost);
  };
  const headSyl = head && isSyllable(head[head.length - 1]) ? dec(head[head.length - 1]) : null;

  // Cluster coda: the nominal ㅁ fused into an ㄹ stem. 만듦 is 만들 + ㅁ. It
  // makes a noun, so no ending follows: 닮은 is 닮다's, not 달다's.
  if (t === "ㄻ") {
    if (ending === null) add(l, v, "ㄹ", 1);
    return out;
  }

  let fusedPast = false;
  if (t === "ㅆ" && l === "ㅇ" && (v === "ㅐ" || v === "ㅒ" || v === "ㅖ")) {
    // ㅎ-irregular past on an ㅇ-initial syllable: 하얬 is 하얗 + 았, 허옜 is
    // 허옇 + 었.
    if (v === "ㅐ") { addH(l, "ㅏ", 2); addH(l, "ㅓ", 2); }
    if (v === "ㅒ") addH(l, "ㅑ", 2);
    if (v === "ㅖ") addH(l, "ㅕ", 2);
    return out;
  }
  if (t === "ㅆ" && l === "ㅇ" && (v === "ㅝ" || v === "ㅘ" || v === "ㅕ")) {
    // Past on an ㅇ-initial fused vowel: 웠 is 우 + 었 (배웠 is 배우 + 었),
    // 왔 is 오 + 았, 였 is 이 + 었 (고였 is 고이 + 었). The same 웠 and 왔
    // are the ㅂ-irregular past when the syllable before is open: 더웠 is
    // 덥 + 었, 도왔 is 돕 + 았.
    if (v === "ㅝ") add(l, "ㅜ", "", 2);
    if (v === "ㅘ") add(l, "ㅗ", "", 2);
    if (v === "ㅕ") add(l, "ㅣ", "", 2);
    if ((v === "ㅝ" || v === "ㅘ") && headSyl && headSyl[2] === "") putB(2);
    return out;
  }
  if (t === "ㅆ" && l !== "ㅇ") {
    // Fused past: 갔 is 가 + 았, 했 is 하 + 였, 됐 is 되 + 었, 봤 is 보 + 았.
    // An 었 or 았 with its own ㅇ initial is stripped as an ending instead.
    fusedPast = true;
    t = "";
    add(l, v, "", 1);
  }
  if (t === "") {
    const base = fusedPast ? 2 : 1;
    // An -어 form stands alone, under the past, or before the endings that
    // take one. 돼 is also how 되 is often typed (돼는, 돼면; but 돼지 is the
    // pig).
    const infinitive = fusedPast || ending === null || TAKES_INFINITIVE.has(ending);
    // 아 follows a stem in ㅡ only where ㅏ or ㅗ stands before the ㅡ: 따 is
    // never 뜨다's, whose form is 떠.
    const afterBright = headSyl !== null && "ㅏㅑㅗ".includes(headSyl[1]);
    const dropsEu = l !== "ㄹ" || REGULAR_REU.test(head);
    if (infinitive || (last === "돼" && !ending.startsWith("지"))) {
      // Fused infinitive vowels on an open syllable.
      if (v === "ㅘ") { add(l, "ㅗ", "", base); add(l, "ㅗ", "ㅎ", base); } // 봐 is 보 + 아; 놔 is 놓 + 아
      if (v === "ㅝ") add(l, "ㅜ", "", base);                            // 줘 is 주 + 어
      if (v === "ㅙ") add(l, "ㅚ", "", base);                            // 돼 is 되 + 어
      if (v === "ㅐ" && l === "ㅎ") add(l, "ㅏ", "", base);               // 해 is 하 + 여
      if (v === "ㅕ") add(l, "ㅣ", "", base);                            // 켜 is 키 + 어; 져 is 지 + 어
      if (v === "ㅔ" && l === "ㅅ" && (ending === null || ending === "요")) add(l, "ㅣ", "", base); // 잡수세(요) is 잡수시 + 어요
      if (v === "ㅓ" && dropsEu) add(l, "ㅡ", "", base);                          // 써 is 쓰 + 어 (으-drop)
      if (v === "ㅏ" && afterBright && dropsEu) add(l, "ㅡ", "", base);            // 바빠 is 바쁘 + 아 (으-drop)
      // ㅎ-irregular before a vowel: 그래 is 그렇 + 어, 빨개 is 빨갛 + 아, 벌게
      // is 벌겋 + 어, 하얘 is 하얗 + 아, 허예 is 허옇 + 어.
      if (v === "ㅐ") { addH(l, "ㅏ", base); addH(l, "ㅓ", base); }
      if (v === "ㅔ") addH(l, "ㅓ", base);
      if (v === "ㅒ") addH(l, "ㅑ", base);
      if (v === "ㅖ") addH(l, "ㅕ", base);
    }
    // ㅎ-irregular before ㄴ, ㄹ, ㅁ or an 으-initial ending, where the ㅎ
    // (and the 으) drop: 빨간 is 빨갛 + ㄴ, 그러니 is 그렇 + 으니, 이런 is
    // 이렇 + ㄴ.
    if (!fusedPast && (v === "ㅏ" || v === "ㅓ" || v === "ㅑ" || v === "ㅕ") && ending &&
        ("ㄴㄹㅁ".includes(ending[0]) || "니면며오냐세셔셨시십".includes(ending[0]))) {
      addH(l, v, base);
    }
    // 르-irregular: 몰라 is 모르 + 아, 불러 is 부르 + 어. The ㄹ doubled onto
    // the syllable before, so that syllable must carry an ㄹ coda.
    // (노르다 makes 노르러: 놀러 is 놀다's.)
    if (infinitive && headSyl && l === "ㄹ" && (v === "ㅏ" && afterBright || v === "ㅓ") && headSyl[2] === "ㄹ" &&
        !head.endsWith("놀")) {
      put(head.slice(0, -1) + comp(headSyl[0], headSyl[1], "") + "르", base);
    }
    // ㅂ-irregular: 더워 is 덥 + 어, 도와 is 돕 + 아, 무거우(ㄴ) is 무겁 + 은.
    // The fused syllable is ㅇ-initial and the stem syllable open.
    if (l === "ㅇ" && (infinitive && (v === "ㅝ" || v === "ㅘ") || v === "ㅜ") && headSyl && headSyl[2] === "") putB(base);
    // ㅅ-irregular: 나아 is 낫 + 아, 지어 is 짓 + 어, 지으(면) is 짓 + 으면. An
    // ㅇ-initial vowel syllable after an open stem syllable.
    if (l === "ㅇ" && (infinitive && (v === "ㅏ" || v === "ㅓ") || v === "ㅡ") && headSyl && headSyl[2] === "") {
      putS(head.slice(0, -1), headSyl[0], headSyl[1], base);
    }
    // An 으-initial ending stripped from an open stem: either the stem
    // dropped an ㅅ (지으면 is 짓 + 으면) or the 으 belongs to the stem and the
    // ending was vowel-initial (모았 is 모으 + 았, 부었 is 붓 + 었).
    if (ending && vowelInitial(ending) && !fusedPast) {
      putS(head, l, v, 1);
      put(stem + "으", 1);
    }
    // 러-irregular: 푸르러 is 푸르 + 러, 이르렀 is 이르 + 렀.
    if (infinitive && l === "ㄹ" && v === "ㅓ" && head.endsWith("르")) put(head, base);
    // ㄹ-drop: 사는 is 살 + 는, 압니다 is 알 + ㅂ니다, 아세요 is 알 + 세요, 간
    // is 갈 + ㄴ, 아나요 is 알 + 나요. Only before ㄴ, ㅂ, ㅅ or 오, as a
    // syllable or a jamo, and never on a past stem (갔니 is not 갈다's). Before
    // the bare 나 only for 알다: 너나 and 이나 are a word and a particle.
    if (ending && !fusedPast && (ending !== "나" || last === "아") && ("ㄴㅂ".includes(ending[0]) || "니는네나냐느ㅂ세셔셨시십소오우".includes(ending[0]))) {
      add(l, v, "ㄹ", 1);
    }
  }
  // 말다 drops its ㄹ in the bare imperative too: 마, 마요, 마라, 마렴.
  if (last === "마" && (ending === null || ["요", "라", "렴"].includes(ending))) add(l, v, "ㄹ", 1);
  if (t === "ㄹ" && ending && vowelInitial(ending) && (!REGULAR_D.has(comp(l, v, "ㄷ")) || head.endsWith("깨"))) {
    // ㄷ-irregular: 들어 is 듣 + 어, 걸으면 is 걷 + 으면, 깨달아 깨닫 + 아.
    add(l, v, "ㄷ", 1);
  }
  return out;
}

// ------------------------------------------------------------------ generator

/**
 * Every lemma the layer grammar and the restoration rules can reach from
 * `form`, as a Map of lemma to {rest, passes} in generation order: the
 * restoration cost and the number of endings stripped on the cheapest
 * route (lowest restoration cost, then most endings stripped). Each stem is
 * remembered with the ending adjacent to it and the fewest passes that
 * reached it.
 */
function candidates(form, finals) {
  const stems = new Map();
  const note = (stem, e, passes, ending) => {
    if (stem && (!stems.has(stem) || stems.get(stem).passes > passes)) {
      stems.set(stem, { e, passes, ending });
    }
  };
  note(form, null, 0, "");
  const starts = [[form, 0, ""]];
  if (form.endsWith("요") && form.length >= 3) starts.push([form.slice(0, -1), 1, "요"]);
  for (const [f0, p0, yo] of starts) {
    for (const e of finals(f0)) {
      const s1 = stripOne(f0, e);
      if (s1 === null) continue;
      // 요 closes a sentence and a nominal does not: 그럼요 is 그럼 "sure".
      if (yo !== "" && NOMINAL.has(e)) continue;
      note(s1, e, p0 + 1, e + yo);
      let layer = [[s1, p0 + 1, e, e + yo]];
      for (let round = 0; round < 2; round += 1) {
        const nxt = [];
        for (const [f1, p1, , ending] of layer) {
          for (const tense of TENSE) {
            const s2 = stripOne(f1, tense);
            if (s2 !== null) {
              note(s2, tense, p1 + 1, tense + ending);
              nxt.push([s2, p1 + 1, tense, tense + ending]);
            }
          }
        }
        if (nxt.length === 0) break;
        layer = layer.concat(nxt);
      }
      for (const [f2, p2, next, ending] of layer) {
        for (const h of HON) {
          // 셔 is 시 + 어 (하셔서) and 세 stands before 나 alone (하세나): 지세는
          // and 자세도 hold neither.
          if (h.endsWith("셔") && !TAKES_INFINITIVE.has(next)) continue;
          if (h.endsWith("세") && next !== "나") continue;
          const s3 = stripOne(f2, h);
          if (s3 !== null) note(s3, h, p2 + 1, h + ending);
        }
      }
    }
  }
  const out = new Map();
  for (const [st, { e, passes, ending }] of stems) {
    for (const [r, rest] of restoreStems(st, e)) {
      const lemma = r + "다";
      if (lemma === form) continue;
      const have = out.get(lemma);
      if (!have || rest < have.rest || (rest === have.rest && passes > have.passes)) {
        out.set(lemma, { rest, passes, ending });
      }
    }
  }
  return out;
}

/** Pinned output bound: the worst input degrades by truncation. */
export const DECONJUGATE_CAP = 64;

/**
 * Candidate lemmas for an inflected surface form, at most DECONJUGATE_CAP
 * of them. [] unless the surface is two or more hangul syllables and
 * nothing else.
 *
 * Order (SPEC): by restoration cost, so a bare stem plus endings comes
 * before a fused past and that before an irregular; at equal cost, the
 * reading that explains more of the surface as endings comes first (먹다
 * before 먹었다 for 먹었어, since 먹었 still holds the tense infix); then
 * generation order, so the sort is stable and pinned. One candidate sorts
 * last whatever its cost: the surface plus 다 as it stands (먹었어다). It
 * explains no ending, yet it must stay a candidate, because a vowel-final
 * stem is its own infinitive (나가 is 나가 + 아, and 나가다 is the lemma).
 */
export function deconjugate(surface, opts) {
  return conjugatedReadings(surface, opts).map((reading) => reading.lemma);
}

/** The latest answers of conjugatedReadings: the lookup asks for a tail again in each of its rules. */
const readingsMemo = new Map();
const READINGS_MEMO_MAX = 2000;

/** deconjugate, with the ending each lemma was reached through ("" for none). */
export function conjugatedReadings(surface, opts) {
  // The two-syllable floor keeps a lone syllable in the reading-browse
  // channel. One caller opts out (bound-noun ADDENDUM, 2026-10-25): the
  // modifier form in front of 거 (할거야) is often one syllable, and there it
  // is part of a longer run, never a selection on its own.
  // `rare: true` reads the contractions and the endings of print instead of
  // the full inventory (있긴, 있으나); the caller asks only when that found
  // nothing.
  const floor = opts && opts.minSyllables === 1 ? 1 : 2;
  if (typeof surface !== "string" || surface.length < floor) return [];
  const rare = Boolean(opts && opts.rare === true);
  const key = rare ? surface + "+" : surface;
  let readings = readingsMemo.get(key);
  if (readings === undefined) {
    readings = readConjugated(surface, rare);
    if (readingsMemo.size >= READINGS_MEMO_MAX) readingsMemo.clear();
    readingsMemo.set(key, readings);
  }
  return readings.slice();
}

function readConjugated(surface, rare) {
  for (const ch of surface) {
    if (!isSyllable(ch)) return [];
  }
  const asIs = surface + "다";
  const found = [...candidates(surface, rare ? RARE_FINAL : FINAL)];
  found.sort((a, b) => {
    if (a[0] === asIs) return 1;
    if (b[0] === asIs) return -1;
    return (a[1].rest - b[1].rest) || (b[1].passes - a[1].passes);
  });
  return found.slice(0, DECONJUGATE_CAP).map(([lemma, { ending }]) => ({ lemma, ending }));
}

/**
 * Helper verbs ADDENDUM (2026-11-03): the lemmas `surface` can be the -어
 * form of, the form a helper verb follows (보여주고 is 보여 + 주고). Only
 * that one ending is read, so 보여 is 보이다 and never 보다 + 여, and a closed
 * last syllable is no -어 form at all (안 is not 안아). Generous like
 * deconjugate, ordered by restoration cost then generation order; the
 * caller's dictionary is the gate. [] for anything that is not hangul
 * syllables ending in an open syllable with one of INFINITIVE_VOWELS.
 */
export function infinitiveLemmas(surface) {
  if (typeof surface !== "string" || surface.length < 1) return [];
  for (const ch of surface) {
    if (!isSyllable(ch)) return [];
  }
  const [, v, t] = dec(surface[surface.length - 1]);
  if (t !== "" || !INFINITIVE_VOWELS.includes(v)) return [];
  const costs = new Map();
  const add = (stem, ending) => {
    for (const [r, cost] of restoreStems(stem, ending)) {
      // 하다 verbs are irregular: their -어 form is 해 or 하여, never 하.
      if (ending === null && r === surface && r.endsWith("하")) continue;
      const lemma = r + "다";
      if (!costs.has(lemma) || costs.get(lemma) > cost) costs.set(lemma, cost);
    }
  };
  // The ending fused into the stem (보여 is 보이 + 어, 해 is 하 + 여), or a
  // stem whose own vowel absorbed it (가 is 가 + 아).
  add(surface, null);
  // The ending as its own syllable (먹어, 잡아), and the written-out 하여.
  for (const e of ["어", "아"]) {
    const stem = stripOne(surface, e);
    if (stem !== null) add(stem, e);
  }
  if (surface.endsWith("하여")) add(surface.slice(0, -1), "여");
  return [...costs].sort((a, b) => a[1] - b[1]).map(([lemma]) => lemma);
}
