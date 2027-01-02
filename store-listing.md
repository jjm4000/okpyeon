# Chrome Web Store listing

<!-- Firefox (addons.mozilla.org) uses the same texts. What it needs besides is
     under "Firefox" at the end. -->

## Name

Okpyeon: Korean Hanja Popup Dictionary

## Short description (manifest `description`, 132 char limit)

Highlight a Korean word to see its hanja and English meaning, or hanja, hanzi, or kanji to read them in Korean. Works offline.

<!-- 126 chars. It comes from the package, so a change needs a new package. -->

## Detailed description

<!-- Chrome shows this field as PLAIN TEXT: no markdown, no bold. Firefox reads it
     as Markdown and keeps the line breaks, so the same text works there. The
     dash-wrapped uppercase lines are the section separators, pasted as they are.
     This is the text given for 1.6 (2027-01-02), written after eight reviewers
     read the old one. The Korean interface is left out here (Jesse cut it: English
     readers do not need it). Every count under WHAT IS INSIDE is taken from the
     built data: recount them before each upload. "Other Korean words" counts
     loanwords and mixed words too; about 7,000 are native. -->

Okpyeon is a popup dictionary for people who read or study Korean. Highlight a Korean word on a web page and a card opens with its meaning, its hanja, and what each character means. It is free and works offline.

Hanja are the Chinese characters that much of Korean vocabulary is built from, the way many English words are built from Latin. The 국 in 한국 (Korea), 국민 (the people of a nation), and 외국 (foreign country) is 國, which means country. Click 國 on a card to see other words that use it.

Your browser will say Okpyeon can read and change your data on all websites, because the card has to open on whatever page you are reading. It only looks up the text you highlight or Alt+click, and never sends it anywhere. The source code is at github.com/jjm4000/okpyeon. After installing, reload any tabs you already had open.

--  HOW TO LOOK UP A WORD  --
Highlight or double-click a word. You can leave the particle in: 국민의 opens 국민. Alt+click (Option+click on a Mac) also works, even on pages that block selecting, such as some Naver blogs. In a PDF or a text box, right-click the selection to look it up in the sidebar. To type a word, click the toolbar icon to open the sidebar, or type hj, a space, and the word in the address bar.

Okpyeon looks up words and does not translate sentences. The search box takes hanja, Korean, and romanized Korean, not English.

--  KOREAN WORDS INTO HANJA  --
When several words share a spelling, the popup lists them all: 방화 can be 防火 (fire prevention) or 放火 (arson). Long words split into shorter ones: 자본주의 (capitalism) is 자본 (capital) and 주의 (-ism). Highlight a single syllable like 국 to list every hanja with that reading. If a word has no English definition, the card shows a Korean one when there is one.

--  CHARACTERS INTO KOREAN  --
Highlight a hanja to see its English definitions and common words that use it. For common characters the card also shows the eumhun, the name Koreans use for a character, made of its meaning and its reading. The eumhun of 國 is 나라 국: 나라 means country, and 국 is how it is read.

--  SAVED WORDS AND ANKI EXPORT  --
Star any card to save it into a folder. A folder exports as a text file that Anki can import, or as a CSV spreadsheet. You can choose what goes on each side of the Anki cards in the settings. To move your list to another computer, save a backup file and load it there.

--  IF YOU KNOW JAPANESE OR CHINESE  --
Many Korean words are written with the same characters as the Japanese or Chinese word. For example, 圖書館 (library) is 도서관 in Korean, としょかん in Japanese, and túshūguǎn in Mandarin. Two settings add the Japanese and Mandarin readings to the cards. Most simplified Chinese and Japanese forms open the same cards (国 opens 國), so you can also use it on Chinese and Japanese pages.

--  CHARACTERS SPLIT INTO PARTS  --
A character's card shows what it is made of (樂 = 幺 + 白 + 幺 + 木) and which other characters use it as a component. The part that gives a character its sound is marked. For example, in 請 (청), that part is 靑 (청).

--  WORDS WITHOUT HANJA  --
Native Korean words and loanwords get cards too. A conjugated form finds its dictionary form: 먹었어 (ate) opens 먹다 (to eat). A short form names its full word: 갖다 is short for 가지다 (to have). You can turn these words off in the settings.

--  NO KOREAN KEYBOARD NEEDED  --
In the search box, toddlf (what would normally be the keys for ㅅㅐㅇㅇㅣㄹ on a Korean keyboard) finds 생일, and gungmin or gukmin (romanized versions) finds 국민.

--  SCHOOL LEVELS  --
Middle school and High school mark the 1,800 characters on the Korean Ministry of Education list. All others are marked Advanced or Rare, which is Okpyeon's own classification.

--  TURN IT OFF ON A SITE  --
The three-dot menu at the top right of the popup turns it off on that site. To turn it back on, go to Disabled sites in the settings.

--  WHAT IS INSIDE  --
- 9,367 hanja characters, 3,518 of them with eumhun and 8,654 with English definitions
- 53,266 Korean words with hanja, 18,205 of them with English definitions. Most of the others have a Korean definition
- 17,377 other Korean words: native words, loanwords, and mixed ones
- 4,582 people with hanja names, most of them from Korean history
- Japanese readings for 3,484 characters and 25,081 words, Mandarin readings for 9,147 characters and 21,395 words
- 9,083 characters split into parts, with the part that gives the sound marked in 7,251
- 4,101 variant forms, including simplified Chinese and Japanese ones

--  SOURCES  --
Definitions and word lists: English Wiktionary via kaikki.org (CC BY-SA), and Unicode Unihan for some characters. Korean definitions, and 25,479 of the words: 우리말샘, National Institute of Korean Language (CC BY-SA 2.0 KR), and Korean Wiktionary for characters (CC BY-SA). Variant forms: Wiktionary (English and Japanese) and Unihan. Chinese readings and sound-giving parts: Wiktionary and Unihan. Japanese readings: the joyo kanji table via Wikipedia (CC BY-SA) and Unihan, and for words JMdict (EDRDG, CC BY-SA 4.0). Word frequencies: FrequencyWords by Hermit Dave, from OpenSubtitles 2018 (CC BY-SA 4.0). Parts: BabelStone IDS (public domain). School levels: the Korean Wikipedia article 대한민국 중고등학교 기초한자 목록 (CC BY-SA 4.0).

Support the project: ko-fi.com/okpyeon

## Korean listing (dashboard language 한국어)

<!-- The name and the short description come from the package (_locales/ko), so
     only the detailed description is pasted here. Same rules as the English.
     It addresses native speakers, not learners of Korean (Jesse's rule), so the
     section about typing without a Korean keyboard is left out.
     This is the text given for 1.6 (2027-01-02). -->

Name (from the package): 옥편: 한자 팝업 사전

Short description (from the package, 84 chars): 웹 페이지에서 한글로 쓴 단어를 드래그하면 한자와 뜻풀이가, 한자를 드래그하면 음훈과 뜻풀이가 나옵니다. 무료이고 인터넷 연결 없이도 쓸 수 있습니다.

Detailed description:

옥편은 웹 페이지에서 바로 쓰는 한자 사전입니다. 한글로 쓴 단어를 드래그하면 한자와 뜻풀이가 담긴 카드가 뜹니다. 예를 들어 ‘균열’을 드래그하면 龜裂이 나오고, 거북의 등 무늬처럼 갈라진다는 뜻임을 알 수 있습니다. 한자를 드래그하면 음훈(國은 나라 국)과 뜻풀이, 그 글자가 들어간 단어가 나옵니다.

무료이고 광고가 없으며 인터넷 연결 없이도 쓸 수 있습니다. 설치할 때 모든 웹사이트의 데이터를 읽고 변경할 수 있다는 안내가 나오는 것은, 보고 있는 페이지 위에 팝업을 띄워야 하기 때문입니다. 드래그하거나 Alt+클릭한 글자만 사전에서 찾으며, 그 글자를 어디로도 보내지 않습니다. 소스 코드는 github.com/jjm4000/okpyeon에 공개되어 있습니다. 설치하기 전에 열어 둔 탭은 새로고침해 주세요.

--  찾는 방법  --
- 드래그: 단어를 드래그하거나 더블클릭합니다. ‘국민의’처럼 조사가 붙어 있어도 됩니다.
- Alt+클릭(Mac에서는 Option+클릭): 일부 네이버 블로그처럼 드래그가 막힌 페이지에서도 쓸 수 있습니다.
- 오른쪽 버튼: PDF나 입력창에서는 단어를 선택하고 마우스 오른쪽 버튼을 누른 뒤 ‘옥편에서 … 찾기’를 고르면 사이드바에 나옵니다.
- 직접 입력: 툴바의 옥편 아이콘을 누르면 검색창이 있는 사이드바가 열립니다. 주소창에 hj를 입력하고 스페이스 키를 누른 뒤 단어를 입력해도 됩니다.

--  한글로 쓴 단어의 한자  --
한자 표기와 뜻, 글자별 음훈이 나옵니다. ‘방화’(防火, 放火)처럼 소리가 같은 한자어는 함께 보여 줍니다. 긴 단어는 나누어 보여 줍니다(자본주의는 자본과 주의). ‘국’처럼 한 글자만 드래그하면 음이 같은 한자가 모두 나옵니다.

--  한자의 음훈과 쓰임  --
신문 제목에 나오는 與나 野 같은 한자도 드래그하면 음훈과 뜻풀이, 그 글자가 들어간 단어가 나옵니다. 중국 간체자와 일본 신자체도 대부분 한국에서 쓰는 한자로 찾아 줍니다(国은 國). 중국어와 일본어 페이지에서도 쓸 수 있습니다.

--  한자의 짜임  --
한자 카드에는 그 글자를 이루는 부분(樂 = 幺 + 白 + 幺 + 木)과 그 글자가 들어간 다른 한자가 나옵니다. 소리를 나타내는 부분에는 표시가 붙습니다. 예를 들어 請(청할 청)에서는 靑(푸를 청)이 소리를 나타냅니다.

--  단어 저장과 내보내기  --
카드의 별을 누르면 폴더에 저장됩니다. 폴더는 CSV 파일이나 암기 카드 프로그램 Anki용 파일로 내보낼 수 있습니다. Anki 카드 앞뒷면에 넣을 항목은 설정에서 고릅니다. 백업 파일을 저장해 다른 컴퓨터에서 불러오면 목록을 옮길 수 있습니다.

--  한자가 없는 단어  --
고유어와 외래어도 카드로 보여 줍니다. 활용형을 드래그하면 기본형을 찾아 줍니다. 예를 들어 ‘먹었어’를 드래그하면 ‘먹다’가 나옵니다. 준말은 본말을 함께 알려 줍니다(‘갖다’의 본말은 ‘가지다’). 이런 단어는 설정에서 끌 수 있습니다.

--  한자 등급  --
‘중학’과 ‘고등’은 교육부가 정한 한문 교육용 기초 한자 1,800자입니다. ‘고급’과 ‘희귀’는 그 밖의 한자를 이 확장 프로그램에서 따로 나눈 등급입니다. 한자능력검정시험의 급수와는 다릅니다.

--  일본어와 중국어 독음 (선택)  --
설정에서 켜면 카드에 일본어 독음과 중국어 병음도 나옵니다. 예를 들어 學은 한국어로 학, 일본어로 ガク, 중국어로 xué입니다.

--  사이트별로 끄기  --
팝업 오른쪽 위의 점 세 개 메뉴에서 끄면 그 사이트에서는 팝업이 뜨지 않습니다. 설정의 ‘팝업을 끈 사이트’에서 다시 켤 수 있습니다.

--  한국어 화면과 뜻풀이  --
브라우저가 한국어로 설정되어 있으면 처음부터 한국어로 나옵니다. 뜻풀이는 대부분 국립국어원 우리말샘에서 가져왔고, 카드의 링크로 우리말샘 항목을 바로 열 수 있습니다. 한국어 뜻풀이가 없으면 영어 뜻풀이를 보여 줍니다. 둘 다 없는 항목도 일부 있습니다.

--  알아 두실 점  --
- 실려 있지 않은 단어도 있습니다. 찾은 것이 없으면 팝업이 뜨지 않습니다.
- 한글로 쓴 글을 한자로 바꾸어 주는 기능은 없습니다.
- 부수, 획수, 필순은 나오지 않습니다.
- 이미지나 스캔한 PDF의 글자는 찾을 수 없습니다.

--  수록 내용  --
- 한자 9,367자, 그중 3,518자에 음훈
- 한자어 53,266개
- 그 밖의 단어(고유어, 외래어, 혼종어) 17,377개
- 인명 4,582개
- 한국어 뜻풀이: 한자어 51,142개, 그 밖의 단어 13,577개, 한자 4,923자
- 일본어 독음: 한자 3,484자, 단어 25,081개
- 중국어 독음: 한자 9,147자, 단어 21,395개
- 구성 요소를 보여 주는 한자 9,083자, 그중 7,251자에 소리를 나타내는 부분 표시
- 간체자와 일본 신자체를 포함한 이체자 4,101개

--  출처  --
뜻풀이와 단어: 영어 위키낱말사전 (kaikki.org 제공, CC BY-SA), 일부 한자는 유니코드 Unihan. 한국어 뜻풀이와 한자어 25,479개: 국립국어원 우리말샘 (CC BY-SA 2.0 KR), 한자는 한국어 위키낱말사전도 참고 (CC BY-SA). 이체자: 위키낱말사전(영어, 일본어)과 Unihan. 중국어 독음과 소리를 나타내는 부분: 위키낱말사전과 Unihan. 일본어 독음: 위키백과의 상용한자표 (CC BY-SA)와 Unihan, 단어는 JMdict (EDRDG, CC BY-SA 4.0). 단어 빈도: Hermit Dave의 FrequencyWords, OpenSubtitles 2018 자막 기반 (CC BY-SA 4.0). 한자 짜임: BabelStone IDS (퍼블릭 도메인). 한자 등급: 한국어 위키백과 대한민국 중고등학교 기초한자 목록 (CC BY-SA 4.0).

프로젝트 후원: ko-fi.com/okpyeon

## Screenshots

Chrome takes five for each language. English: `screenshots/1` to `5`. Korean:
`screenshots/ko/1` to `5`. Firefox shows everyone the same set and has all eight
English ones; its caption boxes stay empty. The line above each one is in the picture
(`caption` in `pipeline/make_screenshots.py`).

Promo tiles (Chrome, both languages): `screenshots/promo-440x280.png` and
`screenshots/promo-1400x560.png`.

## Privacy tab (dashboard form)

Single purpose description:

A dictionary of Korean words and Chinese characters (hanja, hanzi, kanji). It shows the reading, the meaning and the hanja of the text that the user selects on a webpage or types into its search box.

sidePanel justification:

Clicking the toolbar icon opens the extension's dictionary in the side panel: a search box over the same offline dictionary that selection lookups use, plus the user's saved words, recent lookups and settings. It reads nothing from the page. The only page text it receives is a selection that the user sends to it with the right-click entry. It makes no network requests.

storage justification:

Users can star dictionary entries to save them into folders for later study and export, see their recent lookups in the sidebar, turn the popup off on sites they choose, and adjust a few preferences such as the default folder and the Anki card layout. Saved entries, recent lookups and settings are kept in chrome.storage.local on the user's own device. Nothing is transmitted anywhere.

contextMenus justification:

Adds one entry, which looks up the selected text in Okpyeon, to the right-click menu. Choosing it opens the extension's side panel on that text, so users can look up words in PDFs and text boxes, where the popup cannot open. The selected text is received only when the user chooses the entry, is matched against the dictionary inside the extension, and is not transmitted.

Host permission justification:

The content script needs to run on all pages, including the frames inside them (a blog post is often a frame of its page), so users can select or Alt+click hanja or Korean text on any website and see a definition popup. It reads only the text the user selects or Alt+clicks, the word after it, which helps to tell two meanings apart, and the site's address, to check it against the user's own list of sites where the popup is turned off. It adds the popup to the page and changes nothing else. It transmits nothing and makes no network requests.

Remote code: No. Data usage: no categories collected; all three certifications checked.

Privacy policy URL: https://jjm4000.github.io/okpyeon/privacy-policy.html
Homepage: https://github.com/jjm4000/okpyeon

## Firefox (addons.mozilla.org)

- Packages: `okpyeon-firefox-<version>.zip` from `pipeline/make_firefox.py`, then Yes
  to the source code question and `okpyeon-source-<version>.zip`. Leave Firefox for
  Android unticked.
- Add-on id: `okpyeon@jjm4000.github.io` (permanent). Data collection: none.
- The summary field takes 250 characters, so the short description fits as it is.
- "Localize for" at the top right of the product page switches to Korean, where the
  name, summary and description are the Korean ones above.
- Edits to the product page are public at once, so make them after the version is
  approved.

Release notes for 1.6.0:

New in 1.6: Word popups are shorter. Click a character's row to open its full card. The option to turn the popup off on a site is now in the ... menu. Alt+click looks up a word. You can save your list to a backup file.

Notes for reviewers (update the version, the commit and the warnings):

Okpyeon is a hanja dictionary. All JavaScript is unminified. It is hand-written except extension/weights.js, a table of word frequencies that pipeline/weigh.mjs writes from the built dictionary files and the FrequencyWords list (OpenSubtitles 2018).

Build environment: any OS (built on Windows 11); Python 3.8 or later, standard library only, no packages to install. Node is not needed to reproduce the package.

Build instructions: unzip the source archive and, from its top folder, run "python pipeline/make_firefox.py". It copies extension/ to dist/firefox/, rewrites only manifest.json for Firefox, and writes okpyeon-firefox-1.6.0.zip. Every file inside it is identical to the one in the submitted package. Only the file dates in the zip differ.

The dictionary files extension/data/*.json are data, not code. pipeline/build.py, which is included, generates them from public dictionary files (Wiktionary via kaikki.org, Unicode Unihan 17.0, 우리말샘, JMdict and others). They and weights.js are in the archive as built. Regenerating them needs about 2 GB of source files and is not needed to reproduce the package. Public repository: https://github.com/jjm4000/okpyeon (commit 74da06e).

The linter gives five warnings. Four are about sidePanel, which is called only in Chrome, behind feature checks; on Firefox the sidebar opens through sidebarAction. The fifth is about a manifest key on Firefox for Android, where the add-on is not offered. The add-on collects no data and makes no network requests except to its own bundled files. Links to Wiktionary and 우리말샘 open in a new tab when clicked.
