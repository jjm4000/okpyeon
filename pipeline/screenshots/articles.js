/*
 * The newspaper pages behind the screenshots, written for them. The names are
 * made up. [[ ]] marks the word a scene highlights. Three stories: a museum's
 * old books (the English set), repairs to old apartment blocks (the Korean set)
 * and a reading room in an empty shop (the Japanese page of both).
 *
 * \u2060 after a closing quote keeps the particle on the quote's line.
 */
const SCREEN = "전시실 한쪽에는 책을 한 장씩 넘겨 볼 수 있는 화면이 있다. 옛 책을 만들 때 쓰던 종이와 먹, 책을 묶던 실을 직접 만져 보는 자리도 마련했다. 주말 오후에는 책을 엮는 과정을 보여 주는 시간이 있다.";
const LABELS = "박물관은 옛 책을 처음 보는 사람도 내용을 알 수 있도록 책마다 짧은 설명을 붙였다. 어린이를 위한 안내서는 전시실 입구에서 나누어 준다.";
const DATES = "전시는 5월 31일까지 이어지며 월요일에는 쉰다. 단체로 관람하려면 박물관 누리집에서 미리 신청해야 한다.";
const FIRE = "박물관은 책을 지키기 위해 전시실의 방화 설비도 새로 갖추었다. 불이 나면 물 대신 가스를 뿌려 끄는 방식이다. 종이는 물에 젖으면 원래 상태로 되돌리기 어렵기 때문이다.";

const RESIDENT = "한 입주민은 “비가 올 때마다 벽을 타고 물이 샌다”\u2060며 “관리비만으로는 고칠 수 없는 집이 많다”\u2060고 말했다.";
const COSTS = "법안에 따르면 나라가 40%, 지방자치단체가 30%를 내고 나머지는 입주민이 부담한다. 국가의 지원은 안전 검사에서 위험하다는 판정을 받은 건물로 한정한다.";
const DOUBTS = "반론도 있다. 새로 짓는 편이 나은 건물까지 고치게 된다는 지적이다. 정부는 검사 기준을 따로 마련해 상반기 안에 공개할 예정이다.";
const NEXT = "법안은 상임위원회 심사를 거쳐 다음 달 본회의에서 처리된다. 시행은 내년 1월로 예정되어 있다.";

const KOREAN = { name: "새벽신문", sections: ["정치", "사회", "경제", "문화"] };
const culture = { ...KOREAN, on: "문화" };
const politics = { ...KOREAN, on: "정치" };
const local = { name: "朝陽新聞", sections: ["地域", "社会", "経済", "文化"], on: "地域" };

/* paper: the line at the top of the page, if the scene shows it. */
export const ARTICLES = {
  "museum-people": {
    paper: culture,
    text: ["전시는 [[국민]] 누구나 무료로 볼 수 있다. 박물관이 수장고에 보관해 온 옛 책 90여 권이 처음으로 한자리에 나왔다. 조선 시대 아이들이 글을 배울 때 쓰던 책이 가장 많다.",
      SCREEN, LABELS, DATES],
  },
  "museum-primer": {
    text: ["천자문은 [[天]]으로 시작해 也로 끝난다. 한자 1,000자를 네 자씩 묶어 지은 책이다. 전시에 나온 천자문에는 표지 안쪽에 책 주인이던 아이의 이름이 붓글씨로 적혀 있다. 손때가 묻은 책장마다 획을 따라 쓴 자국이 남아 있다.",
      SCREEN, LABELS, DATES],
  },
  "museum-magazine": {
    text: ["당시 [[자본주의]]는 낯선 말이었다. 전시에 나온 1920년대 잡지 한 권에는 이 말의 뜻을 독자에게 풀어 주는 글이 실려 있다. 신문과 잡지가 늘면서 새로 들어온 말을 모아 설명하는 책도 따로 나왔다.",
      LABELS, SCREEN, DATES, FIRE],
  },
  "museum-fire": { paper: culture, text: [FIRE, LABELS, DATES, SCREEN] },
  "repairs-cracks": {
    paper: politics,
    text: ["벽에 [[균열]]이 생기고 천장에서 물이 새는 아파트가 해마다 늘고 있다. 수리비를 누가 낼지를 두고 다툼이 이어지자 국회가 법을 고치기로 했다. 비용의 일부는 나라와 지방자치단체가 부담한다.",
      RESIDENT, COSTS, DOUBTS, NEXT],
  },
  "repairs-headline": {
    paper: politics,
    headline: "[종합] [[與]]野, 낡은 아파트 보수비 지원 합의",
    text: ["지은 지 30년이 넘은 아파트의 보수 비용을 나라와 지방자치단체가 나누어 내는 법안이 다음 달 본회의에 오른다. 여야는 지난주부터 세 차례 만나 비용을 나누는 비율을 정했다.",
      RESIDENT, COSTS, DOUBTS, NEXT],
  },
  "repairs-office": {
    text: ["구청이 [[수수방관]]했다는 비판도 나온다. 입주민들은 그동안 여러 차례 민원을 냈지만 책임 있는 답을 듣지 못했다고 말한다. 여야는 지난주부터 세 차례 만나 비용을 나누는 비율을 정했다.",
      RESIDENT, COSTS, DOUBTS, NEXT],
  },
  "repairs-doors": {
    paper: politics,
    text: ["법안에는 방화 시설을 함께 고치는 내용도 담겼다. 방화문이 제대로 닫히지 않거나 스프링클러가 없는 건물이 먼저 지원을 받는다.",
      DOUBTS, COSTS, NEXT],
  },
  "reading-room": {
    lang: "ja",
    paper: local,
    text: ["市内の[[学生]]が、商店街の空き店舗に小さな図書室を開いた。棚に並ぶ約八百冊は、すべて近所の人が持ち寄ったものだ。入会の手続きはなく、誰でも無料で借りられる。",
      "きっかけは、駅前の書店が昨年の春に閉じたことだった。週に三日、授業のない時間に交代で店番をしている。夕方になると、買い物帰りの親子や近くの会社で働く人が立ち寄る。",
      "商店街の組合も家賃の一部を負担している。組合長は「明かりのついた店が一軒増えるだけで、通りの雰囲気が変わる」と話す。夏までに読書会も始める予定だ。"],
  },
};
