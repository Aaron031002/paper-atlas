# 全文對照閱讀（只在本機）設計

日期：2026-11-28　狀態：已與使用者確認

## 目的

讓使用者在自己的電腦上，左邊讀論文原文、右邊讀中文翻譯，段落一段對一段，容易對照。翻譯一篇只做一次，存起來之後重複使用。

## 目標

- 一個 skill（`fulltext-translate`），讓 agent 用一句話完成：匯入全文 → 翻譯 → 告訴使用者去哪裡看。
- 原文與譯文以段落為單位對齊顯示；章節、公式、圖、表、清單、註腳都保留。
- 譯文快取：以段落原文的指紋為鍵，論文改版時只重翻有變動的段落。
- 翻譯工具：開放授權的論文預設由 agent 翻譯；也支援 DeepL 與 OpenAI 相容端點（含 Ollama 等本機模型），在設定檔切換。

## 非目標

- 不支援沒有 arXiv HTML 版的論文（之後可加 PDF 或 ACL Anthology）。
- 不翻譯參考文獻清單（介紹頁已有）。
- 不在線上網站提供任何全文或譯文。

## 絕對不可以發生（anti-goals）

1. 全文或譯文出現在線上網站、git repo 或 GitHub 上。
2. 由 agent（Claude）翻譯非開放授權論文的全文。這類論文只能由使用者設定的翻譯工具翻譯，供個人閱讀。
3. 同一段落重複付費翻譯。

## 授權分類

| 分類 | 條件 | 可用的翻譯方式 |
|---|---|---|
| `open` | 任何 Creative Commons 授權（含 NC、ND，因為譯文不對外散布）、CC0、公有領域 | agent、DeepL、本機模型 |
| `restricted` | arXiv 預設授權（perpetual non-exclusive）、查不到授權 | 只有 DeepL 或本機模型 |

查不到授權時一律當作 `restricted`。

## 做法（已選定）

**資料只存在本機。** 全文與譯文存在 repo 根目錄的 `fulltext/<paper-id>/`，列在 `.gitignore`。`build`（Vercel 用）不讀這個資料夾。只有本機的 `serve` 會在 `/local/` 底下提供它，而且 `serve` 只綁定 `127.0.0.1`。

**防護共四層：** `.gitignore`；`build` 不讀取；`serve` 只在本機；`validate`（含 GitHub Actions）發現 `fulltext/` 有任何檔案被 git 追蹤就報錯。

**全文來源：** arXiv 的 HTML 版（LaTeXML 產生），依序嘗試 `arxiv.org/html/<id>`、`ar5iv.labs.arxiv.org/html/<id>`。連不到網路時，可用 `--html <檔案>` 匯入使用者存下的頁面。授權從 HTML 頁首或 abs 頁的授權連結判斷，也可用 `--license <網址>` 指定。

**解析：** 自寫無相依套件的 HTML 解析器，把 LaTeXML 結構轉成區塊：標題、段落、清單項目、行間公式、圖（含子圖）、表、程式碼、註腳。行內數學式與引用文獻改成佔位符 `⟦n⟧`，翻譯時原樣保留。數學式保留清理過的 MathML，瀏覽器原生顯示，不需要 KaTeX 或網路。

**譯文快取：** `fulltext/<id>/zh.json` 以「段落原文的 SHA-1」為鍵，存譯文、翻譯工具、時間。

**翻譯流程：**
- agent：`fulltext pending <id>` 取出待翻段落 → agent 依 `prompts/fulltext-translate.md` 翻譯 → `fulltext apply <id> <file>` 驗證後寫入。`pending` 對 `restricted` 論文拒絕執行。
- 翻譯工具：`fulltext translate <id> --engine deepl|openai`。金鑰只從環境變數讀取。`--dry-run` 先顯示需要翻譯的字元數。
- `apply` 與 `translate` 都檢查佔位符是否完整，不完整的段落不寫入並回報。

**閱讀頁：** `#/read/<id>`。每一列是一組「原文段落 ↔ 譯文段落」，兩欄上緣對齊；滑過任一邊時兩段一起標亮。章節標題同列左右對照；公式、圖、表橫跨兩欄，圖說與表說左右對照。左側目錄跟著捲動標示目前章節。檢視模式有並排、只看中文、只看英文三種；窄螢幕時每段英文下方接中文。未翻譯的段落顯示「尚未翻譯」，頁首顯示進度、來源、授權與翻譯工具。介紹頁只有在本機找得到這篇的全文時，才顯示「對照閱讀」按鈕。

## 其他考慮過的做法

- 線上公開開放授權論文的譯文：使用者決定一律不公開，所以不做。
- 用 iframe 嵌入 arXiv 頁面再用瀏覽器翻譯：跨網域無法做段落對齊，也無法快取，不採用。
- 用 KaTeX 顯示數學式：需要從 CDN 載入、離線不能用；arXiv HTML 已有 MathML，瀏覽器可原生顯示，所以不用 KaTeX。

## 留給實作者決定

段落切分的細節、MathML 白名單、DeepL 每次請求的批次大小、本機模型的提示詞格式、閱讀頁的字級與間距。
