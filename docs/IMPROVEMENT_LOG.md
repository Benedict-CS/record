# Record 改善紀錄

記錄每一輪的檢查、修正與新功能。最新的在最上面。部署方式：驗證後 push `main`，由 Vercel Git 自動部署（不另外手動 deploy）。

## 2026-12-16 夜間自動優化（02:30–04:00）

使用者睡前交代的需求：
1. 日曆格子不要顯示金額；標記要第一次看就懂。
2. 首頁「待繳卡費 $656」在已繳費後仍顯示 → 查卡費週期邏輯（8 日結帳、24 日繳款）。
3. 備註自動推薦要用全部歷史，不只最近幾天。
4. 報表的股票區太簡陋 → 重新設計；存款與報表的呈現再整理。
5. 報銷只會進國泰活存 → 明確化並在找不到時清楚提示。
6. 首頁新增裡的「每月固定」表單改成乾淨的流程。
7. 手機／平板／電腦版型與 PWA。
8. 備份與還原機制。
9. 全面邏輯檢查（同步、定期扣款、預算），Supabase 不超過免費額度。
10. 配色、排版、美感。

### 執行方式
- 第一波（4 個 subagent）：日曆重新設計／卡費與報銷邏輯／報表與存款呈現／備註推薦與首頁新增。
- 第二波（3 個 subagent，與第一波同時進行，檔案不重疊）：PWA 與 RWD／備份還原／同步、定期扣款、預算邏輯與 Supabase 用量。

### 第一批結果（02:38 驗證通過：tsc / eslint / npm test / build 全過）

| 項目 | 結果 |
|---|---|
| 日曆 | 格子不再顯示金額；改成「有記帳／股票／卡費／備款／已完成」標記，下方固定顯示圖例；月曆上方一行本月合計；電腦版左右兩欄。 |
| 待繳卡費 $656 | 原因：舊公式不看結帳日，12/8 帳單繳清後，12/9 之後的新消費仍被算成「待繳」。現在拆成「待繳卡費（12/24 截止）」與「下期累積（1/8 結帳）」，繳款先抵已結帳的帳單。 |
| 報銷 | 只進國泰活存；找不到國泰活存時會明確提示，不再默默失敗。 |
| 備註推薦 | 原本只讀最近 800 筆、取前 8 個備註比對；改成從全部歷史建索引（只在本機，不增加 Supabase 用量），依開頭相符、使用次數、最近使用、同分類加權排序；空白時顯示該分類常用備註；備註 80% 以上對應同一分類時自動帶入分類。 |
| 首頁新增 | 拿掉內嵌的每月固定表單，改成「設成每月固定 ›」連結，直接開啟每月固定的新增表單。 |
| 報表股票 | 新的「股票投資」卡：淨投入、買進／賣出／股利／手續費＋稅、各檔持股、均價、成本、配置比例條。 |
| 存款頁 | 精簡說明文字、操作按鈕加大；修正均價被四捨五入、美股被當台幣顯示。 |
| 手機／平板／電腦 | 電腦版左側導覽列、內容寬度隨螢幕放大、彈出表單在大螢幕改成置中對話框、固定淺色主題（系統深色模式不影響）。 |
| PWA | 主題色改成米白、離線頁重新設計、登入回呼頁不被快取、iOS 不把金額當電話號碼。 |
| 備份 | 備份格式 v5（驗證、預覽、合併或以備份為準）、還原前自動下載安全備份並可「復原上一次還原」、包含尚未上傳的收據照片；首頁備份提醒（之前其實沒放在任何頁面）現在會出現：30 天或新增 100 筆後提醒，可延後 14 天。 |
| 同步與 Supabase | 修正離線修改的資料可能永遠不會同步到其他裝置；同步合併、30 秒內只上傳不下載、多分頁輪流；收據失敗 30 分鐘後才重試；每月固定扣款出錯時不再無限重試。估計編輯造成的請求減少 70–85%。 |
| 預算 | 兩台裝置重複建立同一預算時不再重複計算。 |

待追蹤：
- Vercel 尚未設定 `CRON_SECRET`（每日提醒的 cron 端點目前只靠 header 判斷）。建議在 Vercel 設定一組隨機的 `CRON_SECRET`。
- 「他人先墊」待還的支出在月摘要中未扣除已收到的報銷／已收回的分帳（與分類明細可能有小差異）。

### 備份與還原設計（給之後維護參考）
資料存在三處：每台裝置的 IndexedDB（畫面以此為準）、登入後的 Supabase（同步，以 updated_at 較新者為準）、使用者自己下載的 JSON 備份。設定 → 備份與還原 →「下載完整備份（JSON）」輸出 v5 格式，含所有同步資料表（含已刪除紀錄）與尚未上傳的收據照片。還原會先驗證、預覽，「合併（建議）」只補缺少的、較新者勝；「以備份為準」把不同的資料改回備份內容（可選擇同時刪除備份裡沒有的）。還原前自動下載目前狀態並在本機保留一份，可「復原上一次還原」。

### 第二批（02:40–03:00）：審查、瀏覽器檢查、修正、新功能

**程式碼審查（2 個只讀 agent）抓到的問題，已修正：**
- ⚠️ 高風險（第一批引入、已上線約 15 分鐘）：同步上傳時把 `updated_at` 改成上傳時間，會變成「最後上傳的裝置贏」，舊的離線修改或已刪除的資料可能蓋過其他裝置較新的版本。已撤回，改回以「修改時間」比較；另外每台裝置每天做一次完整下載，以補足「很久以前離線修改、後來才上傳」的資料；上傳前比對雲端版本，雲端較新就不覆蓋。這個修正單獨先上線（397e5ac）。
- 同步：標記已同步改為單一交易內完成；同步次數上限時排隊的請求不再被丟掉；多分頁鎖等待逾時就跳過，不再兩個分頁同時同步。
- 卡費：預先輸入的未來日期繳款不會提前算成已繳；結帳日超過月底時自動調整；跨過午夜（例如 8 號結帳日）不用重新整理也會更新。
- 股票：尚未指定扣款存款的待交割買進，重新從可用金額保留。
- 備份：沒有資料時清掉舊的還原快照，避免「復原上一次還原」套用到錯的快照。
- 備註索引：換帳號時正確重建；寫入時延遲 300ms 再重建，避免同步時反覆掃描。
- 「更多選項」不會在使用者清空欄位時自己收起；驗證錯誤時自動展開對應欄位。
- 還原備份勾選「同時刪除」時一定會再確認，不會用過期的預覽數字。
- 報銷確認框顯示的存款就是實際入帳的國泰活存；沒有國泰活存時按鈕停用並提示。
- 用詞統一：報銷＝「已收到／已報銷／取消報銷」；分帳＝「收到了／全部收到了／改回別人欠我」；代墊＝「已還給 X／改回我欠別人」。
- 待交割賣出顯示「入帳」而非「扣款」，按鈕寫出交割存款名稱。

**瀏覽器實際截圖檢查（手機 390、平板 820、電腦 1440，9 個頁面＋新增表單）：**
- 每頁都出現的 Next.js 錯誤標記（PwaUpdatePrompt 的 server snapshot 每次產生新物件）已修正。
- 電腦版 + 按鈕蓋住列表 → 寬螢幕時移到內容右側空白處。
- 點「股票」展開的區塊出現在「新增」按鈕下方、手機上看不到 → 改成緊接在卡片下方。
- 電腦版存款分類卡、0050 卡片的空白欄位修正。
- 報表在上期沒資料時顯示「－$4,930」像負數 → 隱藏。
- 利息：設定「不計息」的存款仍顯示月息 → 修正並加測試。

**新功能（依使用習慣）：**
- 首頁「本月投資進度」：0050 本月排定日已買幾次（每次一格，當天才算完成）、共幾股、金額；VOO 本月是否已記錄。
- 存款頁「看明細」：每張信用卡本期帳單（結帳日 → 截止日、待繳／已繳）與下期累積筆數金額，預設收合。

### 第三批（03:00–03:08）：同步再審查、效能

- 同步再審查：沒有無限迴圈、刪除處理正確。修正兩點：完整下載後立刻記錄時間（之後步驟失敗時不會每次同步都重新完整下載，浪費 Supabase 用量）；另一個分頁卡住連續 3 次時，本分頁照常同步，不會永遠跳過。
- 效能：股票面板、卡費摘要、帳戶統計、扣住合計改用索引查詢，不再每次掃描整本帳；搜尋與報表分類明細每次顯示 200 筆，「顯示更多」；搜尋「全選」只選畫面上看得到的紀錄（避免批次刪除看不到的資料）。
- 預設分類「投資收益」顏色從亮黃改為金色（設計規則禁止螢光黃）。
- 已部署：6688179（Ready）。

### 中斷說明
03:08 左右碰到 Claude 的 5 小時用量上限，當時正在跑的 3 個 subagent（效能改動的等價性審查、文字對比度調整、第二輪瀏覽器視覺檢查）被中斷，沒有產出可用結果。第二輪視覺檢查留下的一個未驗證修改（拿掉日曆空白日的「+ 記這一天」按鈕）已還原；它留下的開發伺服器也已關閉。所有已 push 的批次都通過 npm test / tsc / eslint / build。

### 待辦（下次可以做）
1. 效能改動（6688179）的等價性審查沒跑完：建議再確認卡費摘要、帳戶統計改用索引後數字與之前一致（特別是「繳卡費」這種轉入信用卡的轉帳）。
2. 第二輪視覺檢查沒做完：日曆當天面板、預算、搜尋、待處理、設定的備份區、新的「本月投資進度」與「看明細」卡片，還沒在瀏覽器實際看過。
3. 文字對比度（灰色小字、綠色小字）尚未調整。
4. 同步的根本解法需要資料庫變更（伺服器端 `updated_at` 比較 trigger，或伺服器時間欄位），夜間沒有動正式資料庫；目前以「修改時間比較＋每日完整下載＋上傳前比對」處理。
5. Vercel 設定 `CRON_SECRET`（每日提醒 cron 端點的保護）。
6. ~~「他人先墊」待還的支出在月摘要中未扣除已收到的報銷／已收回的分帳。~~ 已修（2026-12-16）。

## 2026-12-16 早上：處理昨晚的待辦

1. **效能改動等價性審查（6688179）**：逐一比對卡費摘要、帳戶統計、扣住合計、定期定額列表改用索引後的查詢，結果與原本整本掃描等價（繳卡費這類「轉入信用卡」的轉帳有被包含；非轉帳列只在 `account_id` 相符時才影響金額）。不需修改。
2. **第二輪瀏覽器檢查**：手機與電腦尺寸看過日曆當天面板、預算、搜尋、待處理、設定備份區、存款看明細、首頁投資進度。修正：
   - 首頁「本月投資進度」：原本「已買 1／4 次」但四格都不是綠色（買進日不在排程日時對不上）。改成「0050 本月買進 N 次」＋每個排程日的日期小標籤（✓／今天／未買／未到）。
   - 預算頁：沒有設定預算的分類收進「設定其他分類預算（N 個未設定）」，頁面不再是一長串空白輸入框。
3. **文字對比度**：`--muted` 改深（#5f6f66 → #52625a）；灰字 #64748B → #556377、綠字 #16A34A → #15803D、藍字 #0284C7 → #0369A1、橘字 #D97706 → #B45309（只改文字色，不改底色）。全部在淺色底上達到約 4.4–6 的對比。
4. **資料庫規則**：新增 `supabase/migrations/029_stale_write_guard.sql`：雲端更新時若新的 `updated_at` 比雲端舊，就略過（較新的保留），讓「較新者勝」在伺服器端也成立。不改動任何資料。**需要使用者登入 Supabase CLI 或在 SQL Editor 執行後才生效。**
5. **CRON_SECRET**：已在 Vercel Production 設定隨機的 `CRON_SECRET`（Secret 類型，值沒有寫進任何檔案）。`/api/cron/reminders` 只接受 `Authorization: Bearer` 標頭，移除網址參數 `?secret=` 的方式（避免密碼出現在網址紀錄）。
   - 另外發現：Vercel 上沒有 `SUPABASE_SERVICE_ROLE_KEY` 和 VAPID 金鑰，所以每日推播提醒目前不會真的送出（端點回 503）。要用推播提醒的話需要另外設定。

## 2026-12-16：股票對帳、複委託（VOO）圈存流程

參考國泰證券／國泰世華的「對帳單、未實現、交割款、圈存」畫面後的取捨：
- **採用**：庫存（股數、均價、投入成本）、待交割、圈存中、月對帳單（淨收付、總付、總收、手續費、交易稅）。
- **不另外做**：委託、成交、購買力、期權、融資這些分頁，對記帳沒有幫助，只會讓畫面變複雜。

改動：
1. **成本改用先進先出（FIFO）**，和國泰「庫存／未實現」的總成本一致。以 12 月對帳單驗算：0050 剩 160 股成本 14,040、加 0056 4,635 = 18,675，和券商相同（差距 ≤ $1 的四捨五入）。已實現損益也改用 FIFO。打開股票頁時會自動把舊資料的成本重算一次（只有數字不同才寫入）。
2. **複委託「圈存中」**：美股買進可選「還沒扣款（圈存中）」或「已扣款」。圈存中會先記入股數、用圈存／預估台幣從可用金額預留，存款餘額不動；銀行扣款後按「確認實扣」輸入實際台幣，App 會算出實際匯率並從國泰活存扣款。圈存中的美股不會被自動交割。預設扣款日 = 成交日後 1 個營業日。
3. **深連結預填**：`/holdings?buyStock=VOO&date=2026-12-15&shares=0.93075&price=644.6413&fee=0.1&twd=19773` 會直接打開填好的買進表單（buyStock 可用代號或 id）。
4. 修正：從提醒或連結打開買進／編輯表單時，若資料剛好更新，表單會打不開（rAF 被取消）。
- 已用 Supabase CLI（唯讀）確認：029 的 trigger 在 9 張同步資料表上都生效；0050／0056 六筆交易與國泰 12 月對帳單逐筆相符（淨收付 −18,919），0050 成本已依 FIFO 更新為 14,039。
- 雲端還沒有 VOO 持股：買進連結加上 `market=US&name=...` 時，若沒有該代號會自動建立（同代號不會重複建立）再打開買進表單。
- 報表：移除「支出／收入排行 TOP 5」，它和上方已依金額排序的分類列表重複（含請客、百分比在列表都有）。

## 2026-12-16：台股收盤行情
- 新增 `/api/quotes/tw?codes=0050,0056`：伺服器向證交所 OpenAPI（STOCK_DAY_ALL，免金鑰、每日收盤）取資料，CDN 快取 30 分鐘，不經過 Supabase。
- `useTwQuotes`（存款頁）：每台裝置最多每 2 小時抓一次（localStorage 快取），收盤價有變才寫回股票的現價，約每檔每天 1 次寫入。
- 股票卡片顯示「12/15 收盤 85.00 ▼2.05（2.35%）· 現值 · 未實現」；「長期投資」卡多一行現值與未實現損益。顏色採台股慣例：漲紅跌綠，和券商 App 一致。
- 下一步：VOO（美股）行情需要 Finnhub 等服務的 API 金鑰；匯率來源待定。

## 2026-12-16：美股行情、匯率、股利提醒、卡費核對、他人先墊修正
- **VOO 行情**：`/api/quotes/us?symbols=VOO` 由伺服器用 Finnhub（金鑰只存在 Vercel 的 `FINNHUB_API_KEY`，用 header 傳送）取報價，CDN 快取 30 分鐘；App 同裝置最多每 2 小時抓一次。估計用量：每天每檔個位數次呼叫，遠低於免費 60 次／分。股票卡片、存款「長期投資」、報表都會用 VOO 現價 × 參考匯率算台幣現值。
- **美元參考匯率**：每次「確認實扣」或直接輸入實際台幣的美股交易，都把實際匯率設為新的參考匯率（圈存金額有 ×1.05 緩衝，不採用）。
- **股利提醒**：`/api/dividends/tw` 讀證交所除權除息預告表（CDN 快取 6 小時，App 每 12 小時最多一次）。首頁在除息前顯示每股股利、可領金額、單次殖利率；除息後顯示「記錄股利」（帶入預估金額），記錄後或 75 天後消失，也可「不用提醒」。除息後預告表不再列出，所以事件存在本機。
- **卡費帳單核對**：每月 8 號結帳後 14 天內，首頁問「App 記錄應繳 $X，和銀行帳單一樣嗎？」，「一樣」就收起（記在本機），「不一樣」直接打開「更新待繳卡費」。
- **他人先墊（待辦 6 已修）**：月摘要的「自己出」對未還的他人先墊支出也扣掉已收到的報銷與已收回的分帳，和分類圓餅一致（month-summary.test.ts 有回歸測試）。
- 免費額度原則已記入工作記憶：所有外部 API 走自家路由＋CDN 快取＋本機快取，Supabase 只在數值改變時寫入，推送合併成少數幾次。

## 2026-12-16：卡費分「本期／下期」、VOO 美國假日、常用範本建議
- **卡費**：「更新卡費」改成兩欄：本期還沒繳的（12/24 截止，已繳清填 0）、下期累積（1/8 結帳、1/24 扣款，填銀行 App 的「未出帳」）。下期金額存成信用卡帳戶的 `card_unbilled_amount`／`card_unbilled_as_of`，計算時當成那天的一筆刷卡：結帳日一到自動變成待繳；不算支出、不影響報表。已記在卡上的消費會扣掉，不重複。需要 migration `030_card_unbilled.sql`。
- **VOO 日期**：新增 `us-market-day.ts`（依規則算 NYSE 假日，含 Good Friday、觀察日）。VOO 買進日 = 15 號遇美股休市順延；扣款日 = T+1 且同時是美股交易日與台灣銀行營業日。
- **常用範本建議**：最近 60 天同樣方式（類型、帳戶、分類、金額、備註）記了 3 次以上、還不是範本的，在「一鍵複用」出現「＋ 名稱 · 記了 N 次」，點一下加入範本，× 不再建議（記在本機）。純本機計算，不打任何 API。

## 2026-12-16：首頁精簡、完整檢查、備份確認
- 「一鍵複用」從首頁移到「記一筆」視窗最上方；點範本後直接記好並關閉視窗。
- 三尺寸（手機、平板、電腦）75 張截圖檢查：無頁面錯誤、無橫向捲動。修正：收支趨勢線條因重播動畫而空白（關閉動畫）；首頁「比上月同期多花」在上月無資料時不再顯示；日曆空白日改為「這天沒有收支紀錄」；卡費核對按鈕在平板／電腦並排；報表持股標示「成本」「占 %」；長期投資現值行縮短；股票買進未填價格時顯示「—」、手續費說明改寫。
- 免費額度（近 30 天）：Vercel CDN 請求 6%、Active CPU 2%、流量 1%、函式呼叫 <1%；Supabase 資料庫 15 MB／500 MB，檔案儲存 0。
- 備份：完整備份包含股票交易（含圈存中）、美元參考匯率、信用卡下期未出帳欄位，format.test.ts 有往返測試。本機提醒狀態（股利、核對、範本建議的「不再提醒」）是每台裝置的偏好，不放進備份。

## 2026-12-16：整體審查（3 個 subagent：金額邏輯、同步／免費額度、用詞／UX）與修正
**金額邏輯**
- 補記定期定額成交後股票現值會被算兩次（11000 應為 6000）→ 修正；刪除補記時把金額還回未補記。
- 美股圈存「確認實扣」在還沒有參考匯率時會留下假的未補記金額 → 先記錄確認前的狀態。
- 編輯已過扣款日的圈存美股會用圈存金額自動交割 → 美股只能透過「確認實扣」。
- 刪除／修改買進導致後面的賣出超過持股（已實現損益被灌大）→ 直接擋下並提示。
- 卡費下期未出帳：改存銀行的「未出帳總額」，每次重新扣掉已記在卡上的消費（之後補記不會重複）；結帳日當天填的算下一期（原本會消失）。
- 卡費帳單核對：本期已繳清就不再問（原本會問 $0，按「不一樣」會把已繳的帳單又加回來）。
- 繳卡費不能選未來日期（原本會從可用重複扣）。
- 日曆繳款截止「已完成」只看結帳日之後的繳款。
- 帳本總覽（淨資產）改用和存款頁相同的卡費總額（含下期與手動未出帳）。
- 美股賣出確認的匯率用正確的淨額計算。
**同步與免費額度**
- 登入時，自動入帳、自動交割、股價寫入、成本重算都等第一次同步完成再做，避免用舊資料覆蓋雲端（例如重複扣款或蓋掉另一台的記帳）。
- 雲端還沒有的新欄位（卡費未出帳、美元匯率）在下載時不再被清掉。
- 行情／股利 API 只接受 App 送出的標準格式，亂加參數不會繞過快取去燒 Finnhub 額度；失敗或空的結果不快取。
- 每日提醒 cron 沒設密碼時一律拒絕。
**用詞與 UX**
- 首頁：卡費核對卡取代同一期間的卡費列；「本月投資進度」移到存款→股票；一鍵複用移到記一筆視窗並改稱「範本」。
- 用詞統一：校正卡費、確認實扣、股票待交割、自付、我欠別人、每月固定、已收到報銷；可用餘額說明改為「已預留待繳卡費、下期卡費與待交割」。
- 深色實心按鈕（提醒、安裝、更新、錯誤頁）改為淺色；搜尋排序改用統一的選取樣式。
**尚未處理（記錄）**：合併下載的原子性（極少見的同時編輯）、trigger 略過舊寫入時的即時偵測（目前靠每日完整下載補回）、還原時未在本機的資料不重新蓋章、少數 localStorage 存取未包 try/catch、國泰可用只扣國泰相關的預留、日曆月合計含未來日期。

## 2026-12-17：VOO 改每月 5 號、報表台股／美股分開小計
- VOO 定期定額：2026-12 是 15 號，之後每月 5 號（`vooScheduleDay`），提醒、日曆、投資進度都跟著改；遇美股休市順延。
- 報表「目前持股」加上小表：台股、美股各自的成本（占比）、現值、損益，以及全部合計；持股列表先台股後美股，比例條順序一致。
- 編輯圈存中的美股交易時，提示改為「扣款後按確認實扣」。
- 對帳單按股票分組（台股在前、美股在後），每檔顯示筆數、買／賣、手續費、交易稅與淨收付。
- 行情每台裝置最多 12 小時抓一次（使用者一天看一次損益即可，更省額度）。
- 對照國泰庫存：台股總成本 23,331 與 App 一致；12/11 賣出的交易稅 4 元在國泰「已實」被依先進先出拆成 3 + 1 顯示。
- 台股部分賣出的成本拆法改成和國泰相同：賣出部分 = 無條件捨去(股數 × 成交價)，該批手續費留在剩下的股數（例：12/09 55 股中賣 5 股 → 452，剩 4,529）。0050 成本 18,696、台股總成本 23,331、已實現 −244，與國泰一致。
- 存款 → 股票最上方加「持股總覽」（台股／美股／全部的成本占比、現值、損益），與報表共用同一個元件。
- 日曆「資金準備（房租＋VOO）」改為跟著 VOO 買進日（2026-12 是 15 號，之後每月 5 號，遇美股休市順延），原本寫死 15 號。
- 行情改成「收盤後才抓」：台股在台北 15:00 後、美股在紐約 16:00 收盤後（台灣清晨 5 點，夏令 4 點）才會有新收盤價；快取的收盤日期比最新收盤舊時才抓，資料源還沒更新時最多每小時重試一次。平常每天每個市場約 1 次請求。

## 2026-12-17：推播通知上線
- Vercel 設定好 `NEXT_PUBLIC_VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`VAPID_SUBJECT`（網站網址）、`SUPABASE_SERVICE_ROLE_KEY`（直接從 Supabase CLI 傳入，未顯示、未寫入檔案）。
- 帳號設定新增「通知」：一個開關，開啟時詢問通知權限並訂閱推播。
- 早上 8:30 左右（cron `30 0 * * *` UTC）：`/api/cron/digest` 只在有事時發一則：今天 0050 買進日、本月 VOO 還沒記、明天 VOO 備款、美股已到扣款日要確認實扣、卡費帳單已出（9 號）、卡費截止前 2 天與當天。
- 晚上 9 點左右（cron `0 13 * * *` UTC）：今天還沒記帳才提醒（提醒時間設 20:00，Hobby cron 誤差 ±1 小時也能發到）。
- 用量：每天 2 次 cron；每位使用者只讀股票與信用卡相關列，量很小。
- 通知改成可選：早上（0050／VOO／信用卡各自開關）與晚上記帳提醒（開關＋20:00／21:00／22:00）。晚上依時段各一個每日 cron（`/api/cron/reminders?slot=20|21|22`），早上 `/api/cron/digest`。早上主題存在 `reminder_prefs.digest`（migration `031_reminder_digest.sql`；未跑前其餘設定照存，早上主題視為全開）。
- 「通知」「備份」從帳號設定拿出來，成為「更多」裡的兩個項目（`/notifications`、`/backup`），規則文件同步更新。
- 日曆資金準備拆開：房租預留維持每月 15 號，VOO 預留跟著 VOO 買進日（之後每月 5 號）；同一天時合併顯示。
- 「記一筆」移除範本（使用者暫不使用），備註推薦已足夠。
- 備註推薦更偏向最近：最近使用分數加重（30 天衰減），很久沒用的高頻備註頻率分數逐漸變小（120 天衰減）；打字搜尋時同分類仍優先。
- 台股收盤改用證交所網站的盤後 CSV（當天下午就有），OpenAPI 版常延到隔天才更新，改當備援；兩者取日期較新的。
- 台股現值／損益改成跟國泰庫存一樣扣掉「今天賣出」的預估費用：交易稅（ETF 0.1%、個股 0.3%，無條件捨去）＋手續費（1 折、最低 1 元），結果無條件捨去。12/16：0050 18,576（−120）、0056 4,412（−223）、合計 22,988（−343），與國泰一致。淨資產仍用未扣費用的市值。
- 對照國泰帳務頁：台股均價改用國泰「成交均價」（持有批次 Σ 無條件捨去(股數×成交價)÷股數，不含手續費）：0050 86.93、0056 46.34；股票卡片顯示已實現損益（0050 −244，FIFO 同國泰「已實」）。
- 持股總覽加台股／美股「依現值」比例條（參考國泰總覽頁）。
- 美股估價改用每日市場匯率 `/api/fx/usdtwd`（open.er-api.com，免金鑰，CDN 12 小時，App 每 12 小時最多一次），同國泰「依昨收匯率」；每筆確認實扣的實際匯率仍保留在交易上。
- 年度／期間投資總結：報表股票卡（選年報表即為全年）多「已實現損益」「已實現＋股利」，每檔顯示期間平均買進價（台股同國泰成交均價算法，美股 USD 含手續費）與期間已實現。以 12 月真實交易驗算：已實現 −244、0050 期間均價 87.79。
- 台股現值改成「每批分開扣賣出費用再加總」（每批交易稅＋手續費、最低 1 元），同國泰：12/16 0050 18,576、12/17 台股 23,844（0050 19,318 = 4,492 + 3×4,942，0056 4,526）。原本整檔一起算會少 1 元。
- 盤中報價：台股 9:00–13:30、美股紐約 9:30–16:00 開盤時，存款／報表頁在畫面上時每 5 分鐘抓一次盤中價（台股：證交所即時行情；美股：Finnhub），標示「盤中 HH:MM」，只在記憶體換價、不寫資料庫；收盤後抓一次正式收盤價寫入。背景或關螢幕不抓。伺服器盤中快取 60 秒，上游每分鐘最多 1 次。

## 2026-12-17 — US value used a stale exchange rate
- Stored VOO amount (19,768) was still valued at the purchase rate while the book rate was 33.09; the device now re-applies the cached rate to the book even when the 12 h fetch window has not elapsed, and the resync no longer flags 0.93075 vs 0.9308 (Postgres keeps 4 decimals on holdings.shares) as a change.

## 2026-12-17 — US 現值 inflated by stale stored amount
- netMarketValue added a phantom "unpriced contribution" (stored holding.amount 19,768 written at the buy rate 33.19 vs 19,706 at 33.09). Unpriced cash now ignores the gap explained by FX. The VOO strip also shows the USD value next to the TWD value.

## 2026-12-17 — US value at the previous day's USD/TWD (國泰 昨收匯率)
- 國泰: 總預估現值 = 股數 × 最新價 × 昨收匯率. The daily rate fetch now keeps a 10-day history on the device and values US holdings at the entry before the newest one. No extra API calls. Verify against 國泰 from 2026-12-18 on.

## 2026-12-20 — 可用餘額 no longer reserves next cycle's card spending
- 可用 = 帳戶餘額 − 待繳卡費 (closed, unpaid) − 待交割. 下期累積 is reserved only after the statement closes (1/8) and becomes 待繳, since salary arrives before the 1/24 due date.

## 2026-12-20 — outlook card, period stock P&L, sync hardening
- 存款 page: 「到 {下期卡費扣款日} 之前」card (cash-outlook.ts): 可用 + scheduled 固定收入 − scheduled 固定支出／定期投資 − 下期卡費 already accrued. Unspent money is not guessed.
- Reports: 股票投資 card leads with 「{期間}股票總損益」= 已實現 + 股利 + 持股未實現.
- Sync: each remote merge now reads, compares and writes in one Dexie transaction (a local edit can no longer slip in between and be overwritten); uploads ask for ids back so a row the server skipped (newer cloud copy) forces a full pull instead of staying silently stale; all localStorage access goes through safe-storage.ts (never throws, client id also kept in memory).
- Copy: 資產明細 says 下期卡費 is reserved after the statement closes; net worth still counts all card debt.

## 2026-12-20 — note suggestions are recency-first; FX history reverted
- note-suggest: recency 50·exp(−age/10) + 12·exp(−age/90), frequency 4·log2(1+n)·exp(−age/60), smaller category boost; age is measured from the real today, not the newest row. A note used yesterday now beats a staple unused for weeks.
- Reverted the 「previous day's USD/TWD」 experiment (no free source matched 國泰's bank rate); US value uses the latest reference rate again.

## 2026-12-20 — outlook card counts only the Cathay savings account
- 「到 {日期} 之前」starts from 國泰活存可用 (balance − 待繳卡費 − 待交割), leaving out 定存 and the small balances kept in other banks. Falls back to all liquid cash if there is no 國泰 savings account.

## 2026-12-20 — removed the outlook card; 可用 is the Cathay savings account only
- Removed 「到 {日期} 之前」 (cash-outlook). The top card is now 國泰活存可用 (balance − 待繳卡費 − 待交割). 定存 is not liquid: 資產明細 shows 活存餘額 and 定存（不算可用）on separate lines.

## 2026-12-23 — night round (five areas, merged and released together)

- Entry: the keypad opens first, the save bar stays pinned, input is no longer lost, batch select fixed.
- Holdings: US sells save the typed shares; 現值 no longer includes DCA cash whose shares are not filled in (cost and P&L unchanged, compared side by side with the previous build); page and stock panel split into smaller files; unused /accounts components removed.
- Reports, budgets, calendar: charts load on demand, amounts such as "12,000" are accepted, deep links work on a fresh load.
- Data: old clean-ups no longer delete real rows on a new device; automatic posts and settlements pull first when local data is old; deleting an expense takes back its received reimbursement.
- Cron, quotes, service worker: failed queries no longer count as "no rows"; pages stay usable offline after a release.
- Not released: splitting TransactionList for speed (branch night/r1, unfinished).

## 2026-12-25 — security update, money and sync audit

- Next.js 16.5.3 and other packages: `npm audit --omit=dev` reports 0.
- Money (`src/lib/db`, tests in `write-path.test.ts`): the first share fill-in keeps the other unfilled contributions; a contribution whose shares are recorded cannot be deleted before its trade; deleting a contribution always refunds the bank; reversing a sell or dividend is refused instead of flooring the bank at 0; a sell cannot predate its shares; undo works when the bank, fund or stock is gone; received reimbursements are applied before the spend; months cut from a 每月固定 rule return when the range covers them again. Existing numbers are not recalculated.
- Sync (`src/lib/sync`, tests in `engine.test.ts`): pages ordered by id; session rechecked before merging a pull; `online` always syncs; receipt photos no longer beat newer edits, come back after removal or get lost when replaced; one refused row no longer blocks the rest; trades of a deleted stock wait locally; emptied holdings still in use are kept.
- Requests: unchanged for a normal sync; +1 small read per new photo; at most 40 extra uploads once when the cloud refuses a row.
- Batch delete in Search: a refused row no longer stops the rest. The message gives both counts and the reason, 「復原」 covers the deleted rows, and refused rows stay selected.
- Slow clock: a Dexie "updating" hook (`edit-stamp.ts`) never lets an edit carry an earlier `updated_at` than the row it changes.
- 每月固定 invest rules move only the difference (`replaceInvestMove`), so a rule can be edited after its fund fell below one contribution.
- Trades of a deleted stock sync to other devices once migration 033 is run. Before that the upload is tried once per page load and waits without an error.

## 2026-12-25 — layout polish

- Header: the book switcher is a small pill beside 「返回」 (or above the title) instead of a full-width row on every page.
- 分類: one grouped list with smaller icons instead of a card per category.
- The round + is hidden on 分類、預算、每月固定、通知、備份, where it covered rows and inputs.
- 存款: 「看明細」 lines up with the rows above it.
- Wide screens: on Home a card without a neighbour takes the full row; in Reports 與上期比較 and 折抵 share one shape and height.

## 2026-12-25 — US holdings valued at 國泰's own rate

- `/api/fx/usdtwd` uses 期交所's USD/NTD close from the last business day before today, less 0.085, rounded to cents. It reproduces all three rates read from 國泰's app (33.01, 33.01, 32.96); the old "market less 0.09" was 0.02 off on 12/25.
- open.er-api.com less 0.09 stays as the fallback. The app asks again when the day changes in Taipei.

## 2026-12-25 — US sell fee

- Selling a US holding assumed no fee. The default is now 國泰's: US$3 per ETF sale, 0.08% for a stock. A typed fee still wins; buys keep US$0.1 (定期定額).
- Already saved trades are not changed.

## 2026-12-25 — send stock trades to the stock app

- 存款／資產 → 股票 has a 「帶到股票練習本」 button. It is a plain link that carries the stock trades after the `#`, which browsers never send to a server. Accounts, balances, spending, notes and names of books are not included (`src/lib/stock-app.ts`, tests beside it).
- The link covers every book, waits for the first sync, and is rebuilt when a trade changes. No extra requests or database writes.
- Shown only when `NEXT_PUBLIC_STOCK_APP_URL` is set.
- `/holdings?kind=stock` opens the stock panel and scrolls to 持股總覽.

## 2026-12-28 — the stock app updates by itself

- 「帶到股票練習本」 had to be pressed after every trade. It is now 「開股票練習本」: pressed once, it connects the stock app, which reads new, changed and deleted trades whenever it is opened.
- Read-only, stock trades only, one account per code. Codes are signed and not stored; the one in the link stops working after a day.
- Requests: one small GET when the stock panel first opens, one POST when the stock app is opened or shown again (and one more six seconds later if nothing was new). No polling, no database writes.
- The privacy page says what the connected app can read.

## 2026-12-28 — budgets carry over to the next year

- Budgets were stored per year, so 1 January started empty and the evening reminder lost its 「預算用了幾 %」. A year without its own amount now uses the latest earlier one, from 2026 on, marked 「沿用 2026 年」. Nothing is written until an amount is changed.
- Clearing a carried amount saves 0（今年不設）; without a row it would come back. In December the page can open next year.
- The evening push counts the budget % the way the app does: annual budgets, carried amounts, only live categories, spending after refunds. Before, it only knew a typed-in monthly total.

## 2026-12-28 — 總資產 and its month ends

- Top of 報表: savings + stocks − unsettled trades − unpaid card bills, and the change since the last month end. Tap for the line, the parts and the list.
- Only today's balances are stored, so past months cannot be worked out. On the last day of each month the 22:00 reminder cron keeps every account's totals (amounts only, no names) in the private Blob store, with that evening's prices and exchange rate; the morning cron fills a gap on the 1st to the 5th. First month: 2026-12.
- The page and the job share one calculation (`src/lib/assets/parts.ts`). In a test with a fake cloud both gave the same total.
- Cost: no new cron and no Supabase writes; one small file per account and month; a device asks about once a month.
- Deleting an account now also removes its weekly backups and month ends (`DELETE /api/account`). The privacy page says that both are kept.

## 2026-12-29 — the app recovers when a file is missing at start

- A script or style file that failed to load (weak signal, or a release at that moment) left the app on its loading screen. It now reloads by itself, at most twice a minute, and then shows 「點一下重新載入」. The same button appears when it is still loading after 20 seconds.
- The six open package advisories (build tools only, one high) are closed.

## 2026-12-29 — intraday 台股 prices show up again

- During the session the page often kept the previous price, because the exchange leaves its main price field empty when a snapshot has no trade. The last trade is now read from its second field, with the time of that trade.

## 2026-12-29 — dividend notices of 台股 ETFs

- The exchange announces an ETF's amount only shortly before the ex date, and the notice waited for an amount, so it would not have appeared for ETFs. It now shows the ex date first (「每股金額還沒公布」), then the estimate, and after the ex date the day the money arrives.

## 2026-12-29 — review of 總資產, dividend notices and backups

- 總資產 and the month-end file could be too high: cash of a 定期定額 without shares yet was guessed from the stored stock amount, which another device may have written with fewer trades or at another rate. It is now never more than what was paid in and not turned into shares.
- An automatic price or rate write pulls first, so a page that stayed open no longer undoes an entry made on another device.
- Recording one dividend ends only its own notice (the nearest pay date), not a newer one of the same ETF. A date the exchange moved no longer shows twice, and when one source is down the app asks again after 30 minutes.
- 確認實扣 of a US purchase no longer replaces the daily broker rate.
- The weekly backup also covers accounts that have only deposits or stocks. Restored books and accounts no longer carry a column the cloud lacks. If the safety copy before a restore cannot be saved, an older one is not kept in its place.

## 2026-12-30 — second review: money, monthly entries, sums, look

- Closing prices and dividend notices also cover 上櫃 stocks and bond ETFs (櫃買中心, official files, asked only for what 證交所 does not list).
- Correcting the trade date moves the settlement date along, unless it was set by hand. A corrected dividend date moves its entry too.
- The 房租預留 amount follows the account to other devices and a new phone.
- 每月固定: editing a rule keeps months that were corrected by hand, months whose shares are recorded, and months paid by a deleted bank. A second device no longer takes the same payment twice while a sync is half done. An empty 開始月份 is refused (it deleted every posted month). A rule may run longer than 24 months.
- 校正卡費: an untouched 下期累積 is no longer stored as the bank's figure. Card payments and refunds of deposits cannot be copied. Two open shares of one friend are one share.
- One rule per number on every page: 自付 takes an entry off once, the calendar counts up to today like Home and the report, held money in the budget matches the report, deleted categories are a single 未分類, comparisons say 「不含待報銷」.
- The MYR ledger no longer shows the TWD investment plan. A link to a later month opens that month.
- Every form asks before a half-filled one is closed. Small buttons have a larger touch area. One minus sign, one date style.
- Finished in the next section: the receipt photo and the balance of two devices.

## 2026-12-30 — balances of two devices, receipts, signing out

- A balance waiting for its upload remembers the cloud version it started from (`moved_from`, this device only). When another device changed it meanwhile, this device's own movements are added to the cloud's number (`src/lib/sync/balance-merge.ts`). A balance typed by hand or restored replaces it, as before.
- The same for one entry corrected on both devices when one of them moved it to another bank: the later version stays, and the bank of the other version gets its money back. Checked with 2,440 random two-device runs per mode.
- A receipt photo is stored together with its entry: a refused save leaves the old photo alone.
- 登出 signs out this device only, and drops its push address, so card bills no longer appear there. Signing in again renews it. Offline with an expired token it says that it has not signed out.
- Restore, undo and the reminder texts were read through: nothing to correct.

## 2026-12-30 — entry forms, export, push addresses

- New Year was rehearsed with a fake clock (12/31 23:59 to 1/1 09:00): year review, monthly entries, carried budgets are right. A review card closed after midnight no longer hides the new month's.
- 複製到今天 tapped twice makes one copy. A card payment cannot be moved to a future date (the bank had paid while the bill stayed open).
- Amounts above what the cloud can keep are refused. A balance may be typed with full-width digits.
- Years of entries are read at once instead of row by row, and no page shows $0 before the entries are read. Invented ledger of 15,000 entries at 4x slower CPU: saving 2.8 → 0.7 s, opening the form 1.1 → 0.6 s, all-years report 1.8 → 0.6 s.
- A lost connection during a sync is said in words instead of an English error.
- Registration is closed (Supabase setting and sign-in page). `AUTH.md` says how to add someone.
- Selling a bond ETF (code ending in B, or D for actively managed ones) is estimated without tax: free until the end of 2036.
- CSV: notes starting with = + - @ are not run as formulas; new last columns transfer_account and splits.
- Notifications are only sent to the push services of Google, Apple, Mozilla and Microsoft (`isPushAddress`).
- `src/lib/db/random-writes.test.ts` tries every kind of write in random order against sums made from the live rows.
