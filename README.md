<div align="center">

# ApiSheet

**接口数据，一键成表。**

开源、纯本地的 Chrome / Edge 浏览器扩展（Manifest V3）：自动捕获网页接口，选数据表、勾字段、筛数据行，一键导出美化 Excel / CSV。

[![Release](https://img.shields.io/github/v/release/TechEden/apisheet?color=1c7c55&label=Release)](https://github.com/TechEden/apisheet/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-1c7c55.svg)](LICENSE)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-1c7c55)
![Chrome 114+](https://img.shields.io/badge/Chrome-114%2B-1c7c55)
[![Stars](https://img.shields.io/github/stars/TechEden/apisheet?color=1c7c55&label=Stars)](https://github.com/TechEden/apisheet/stargazers)

<img src="docs/screenshot-popup.png" alt="ApiSheet 界面预览" width="100%" />

</div>

## ✨ 30 秒了解

| 能力 | 说明 |
| --- | --- |
| 🧲 **自动捕获** | `fetch` / XHR 的 JSON、HTML 表格、HTML 片段 + 尾部 JSON 混合响应；支持同源 / 跨域 **iframe**；大整数保真 |
| 🧩 **自动识别表格** | 顶层数组、`data.list`、键值映射 `{id:{...}}`、单条记录；HTML 表头识别（`thead` / `th` / `colspan` / `rowspan`） |
| 🛠 **整理与筛选** | 按接口归类、收藏、**屏蔽轮询接口**、字段勾选并记忆、行筛选、列排序 / 重命名 / 调序 / 列宽记忆 |
| 📤 **一键导出** | 美化 Excel（微软雅黑 9 号、冻结首行、自动筛选、斑马纹、DEFLATE）、CSV、TSV、JSON、多 Sheet 批量导出 |
| 🧪 **复现与调试** | 复制 Python / cURL / fetch（默认脱敏、可带 HttpOnly Cookie）、翻页抓取（JSON 与 HTML 表格 / 混合响应）、**修改每页数量重新发包**、抓取方案记忆、HAR 导入导出 |
| 🎨 **界面与主题** | 右侧 Side Panel + 浮窗 + 大屏；**森林绿 / 移动蓝 / 极光紫 / 琥珀橙** 四套主题，适配系统深浅色 |
| 🔒 **纯本地** | 解析、导出、偏好保存都在浏览器内完成，无网络请求、无统计、无远程代码 |

## 🎨 配色主题

设置 → 外观配色 一键切换，选择会持久保存，四套主题均适配系统深色模式。

| 森林绿（默认） | 移动蓝 | 极光紫 | 琥珀橙 |
| --- | --- | --- | --- |
| <img src="docs/screenshot-popup.png" width="240" /> | <img src="docs/screenshot-theme-blue.png" width="240" /> | <img src="docs/screenshot-theme-violet.png" width="240" /> | <img src="docs/screenshot-theme-amber.png" width="240" /> |

> 更多截图：`docs/screenshot-standalone.png`（大屏模式）、`docs/screenshot-expanded.png`（展开层级）、`docs/screenshot-menu.png`（操作菜单）、`docs/screenshot-replay.png`（翻页抓取）、`docs/screenshot-settings.png`（设置面板）、`docs/screenshot-dark.png`（暗色模式）、`docs/screenshot-narrow.png`（窄屏侧栏）。当前版本：**1.9.0**。

## 它能做什么

- **默认右侧面板**：点击工具栏图标打开浏览器右侧 Side Panel，不再以弹窗形式遮挡页面上方。窄屏时自动切换为上下布局。
- **页面浮窗**：面板内点击浮窗图标，可在网页右侧注入一个可拖动、可切换「靠右 / 浮动」的浮窗；再次点击关闭。
- **自动捕获**：页面刷新或操作时，`fetch` / `XMLHttpRequest` 返回的 JSON 都会被记录；非 JSON（HTML、图片、脚本等）自动忽略。同时记录请求方法、URL、请求头与可序列化的请求体，用于生成代码与重放。
- **XHR 响应类型覆盖**：除文本 / JSON 外，`responseType` 为 `blob`、`arraybuffer` 的 JSON 响应也会解码捕获。
- **大整数保真**：解析响应原文时，超过 JS 安全整数范围（2^53-1）的裸整数（订单号、雪花 ID 等）会保留为字符串，预览、Excel、CSV、复制 JSON 都不会改写精度。
- **按接口归类**：默认按「方法 + 主机 + 路径」分组（忽略 query），同一接口的多次请求 / 翻页 / 轮询归在一组，显示次数与最新摘要；展开后以缩进卡片 + 连接线展示该接口下的每次请求；支持搜索，或切换为「按时间」排列。
- **接口收藏**：每个接口分组有星标，可收藏 / 取消收藏并持久保存；点工具条「只看收藏」后，列表只显示已收藏接口，收藏分组自动置顶；再次点击显示全部。设置里可一键清除全部收藏。
- **正则过滤规则**：设置里可按站点保存「包含正则 / 排除正则 / 仅当前站点域名」规则，面板刷新后仍生效，可一键清除。
- **点选定位**：开启「定位」后点击页面元素，扩展会提取文本并在已捕获接口中匹配，自动选中对应接口、数据表并填入行筛选关键词。
- **一键定位表格**：自动识别顶层数组、`data.list`、`result.items` 等对象数组；也支持**键值映射**（`{"demo-01": {...}, ...}` 展开为多行，键写入 `_key` 列）、**单条记录**（`{ code, data: { ... } }` 优先取字段最多的 `data`）与标量数组。
- **勾选字段并自动记忆**：嵌套字段展开成 `customer.name`、`address.city`，数组值序列化为 JSON 文本；数据表和字段选择按接口路径保存，最多记 200 个接口，可在设置里清除。
- **表格体验**：点击列头升序 / 降序 / 取消排序；双击表头重命名列（仅影响导出表头）；拖动列标签或表头调整列顺序；拖动表头右边缘调整列宽。列顺序、别名、列宽与排序都会随字段记忆持久保存。
- **默认隐藏空列**：当前数据表中整列都为空的列默认不显示；列标签仍保留，取消勾选「隐藏空列」即可显示。
- **筛选数据行**：对当前可见列做不区分大小写的关键词匹配，多个空格关键词为 AND；预览、Excel、CSV、复制和批量导出使用同一份筛选结果。
- **美化 Excel**：默认 **微软雅黑 9 号**、数据 **垂直居中**；表头加粗白字深绿底、冻结首行、自动筛选、斑马纹、细边框、按内容估算列宽。在 Web Worker 中生成并尽量 DEFLATE 压缩。
- **多种导出 / 复制**：Excel、CSV（防公式注入）、TSV 表格（粘贴进 Excel 自动分列）、当前表 JSON、完整响应 JSON。
- **复制代码**：一键复制可直接运行的 **Python requests**、**cURL**、**fetch** 代码，包含捕获到的 URL、方法、请求头与 JSON / 表单 / 字符串请求体。
- **自动附带浏览器 Cookie**：生成代码时可通过 `cookies` 权限读取接口域名的全部 Cookie（含 HttpOnly），可在设置里关闭。
- **凭据脱敏**：默认开启。复制 Python / cURL / fetch 代码、复制 JSON 与导出 HAR 时，把 `Authorization`、`Cookie`、`token`、`password`、`api_key` 等字段值替换为 `[REDACTED:字段名]`；可在设置里关闭。Excel / CSV 导出保持原始业务数据不变。
- **翻页抓取 / 请求重放**：自动识别 URL query、JSON 请求体、表单体里的 `page / pageNum / pageIndex / offset / start` 等分页参数，按起始值、步长循环请求并合并成一张表；**JSON、HTML 表格与「HTML 片段 + 尾部 JSON」混合响应都支持翻页**（按所选数据表逐页解析表格并合并）。每页间隔可调（默认 300ms），单页失败自动重试 2 次，仍失败则跳过该页继续（连续 3 页失败才停止）；整页签名（行数 + 首行 / 中间行 / 末行 + 列名）判断重复页，可勾选「重复页也继续」强制按页数抓取；遇到空页、重复页、不足一页自动停止，最多 100 页。页数填 1 即只重放当前请求一次。
- **抓取方案记忆**：按接口路径记住翻页参数、起始值、步长、页数、每页数量、间隔与「重复页也继续」；下次打开「翻页抓取」自动回填，点 **按方案抓取并导出** 即可重抓并套用该接口已记住的选表 / 导出列 / 行筛选直接导出 Excel。行筛选与字段配置一样按接口持久保存（清除记忆时一并清除）。
- **HAR 导出 / 导入**：把全部捕获（含响应内容）导出为标准 HAR 1.2，可交给 DevTools / Charles / mitmproxy 打开；也可导入 HAR 文件，离线生成可预览、可导出的数据表条目。
- **刷新不丢**：设置里可开启「本标签页捕获持久保存」，用本地 IndexedDB 按标签页保存，刷新页面后自动恢复；关闭标签页、导航到新地址、关闭开关或点「清空」即清除。
- **批量导出**：勾选多个请求或整个接口分组，导出成一个 Excel 的多个 Sheet，沿用各接口的表、字段、列顺序 / 别名与行筛选。
- **重复请求去噪**：可开启「只保留最新」，并选择去重范围为同完整 URL 或同接口路径（忽略 query）；支持搜索、单条删除、暂停 / 继续、清空、图标角标。
- **批量分组操作**：工具条「全部展开 / 全部收起」可一次展开或收起所有接口下的请求；「按接口 / 按时间」切换分组视图。
- **HTML 文档表格**：识别返回 HTML 且含 `<table>` 的响应（上限 5 MB），用 DOM 解析为表格。自动把 `thead` / 全 `th` 的首行当作**表头**（表头文本作为列名，表头行不再混进数据），处理 `colspan` / `rowspan`，同名表头用 `th[col]` 区分（如 `状态 (STATUS_DESC)`），只有表头没有数据的空模板表直接跳过。
- **混合响应（HTML 片段 + 尾部 JSON）**：老系统常见的 partial render 响应（`<__part_xxx> …html… </__part_xxx>` 后拼一段 `{"context":…,"data":…}`）会自动拆开分析——HTML 里有数据表时用 HTML 表（尾部 `context` / `COUNT` 等协议字段不会产生噪音候选）；HTML 只是表单壳、数据全在尾部 JSON 时（如详情页），自动改用 JSON 的 `data` 单条记录。**按内容嗅探，不依赖 `Content-Type`**（返回 `text/plain` 也能识别）。
- **支持 iframe**：业务页面嵌在同源 / 跨域 iframe 里时，iframe 内发出的接口响应会转发到顶层标签页统一汇总，侧边面板照常显示，详情副标题会标注 `iframe: 主机/路径`。
- **多套配色主题**：设置里可一键切换 **森林绿（默认）/ 移动蓝 / 极光紫 / 琥珀橙**，四套主题都适配系统深浅色，选择会持久保存。
- **翻页抓取增强（1.9.0）**：HTML 表格与混合响应也能翻页合并；每页间隔可调、单页失败自动重试 2 次、失败页跳过继续；整页签名判重并支持「重复页也继续」；行筛选与抓取方案按接口记忆，下次点 **按方案抓取并导出** 一键重抓 + 导出。
- **界面重构（1.8.0）**：详情区操作收进「翻页抓取 + 复制代码 ▾（Python / cURL / fetch）+ 更多 ▾（完整响应 / 复制地址 / 屏蔽此接口）」；分组行把次数移到第二行，路径不再被挤压；卡片化表格 / 工具条、统一焦点环与动效；`/` 快捷键聚焦搜索，`Esc` 关闭菜单。
- **纯本地**：解析、导出、偏好保存均在浏览器内完成，不上传数据，不需要联网。

## 安装

1. 克隆仓库：`git clone https://github.com/TechEden/apisheet.git`
2. 打开 `chrome://extensions`（Edge 为 `edge://extensions`）。
3. 开启「开发者模式」。
4. 点击「加载已解压的扩展程序」，选择仓库根目录（含 `manifest.json` 的 `apisheet/` 目录）。
5. 固定图标到工具栏，打开目标网页并刷新一次。
6. 点击工具栏图标，默认打开右侧面板。

> 要求 Chrome / Edge **114+**（Side Panel API）。从旧版升级时重新加载目录即可；`sidePanel` 用于右侧面板，`storage` 只保存偏好；`cookies` 仅在生成代码时读取当前接口域名的 Cookie（含 HttpOnly），可在设置里关闭「附带浏览器 Cookie」；开启「刷新不丢」时捕获会临时写入扩展的 IndexedDB，关闭开关 / 清空 / 关闭标签页即删除。

### 方式 B：下载压缩包

从 GitHub Releases（或仓库页面「Code → Download ZIP」）下载后解压，再按方式 A 加载解压出的目录即可。

## 使用步骤

1. 打开目标网页，**刷新页面**或触发一次会加载数据的操作。
2. 点击工具栏图标打开右侧面板；左侧按接口归类，最新在上。
3. 展开某个接口分组，或点「最新」查看最近一次响应；也可用搜索框过滤 URL / 方法 / 状态码。工具条里「全部展开 / 全部收起」一次展开或收起全部，「按接口 / 按时间」切换排列方式，「只看收藏」过滤出星标接口。设置里可选择去重范围为同完整 URL 或同接口路径。
4. 右侧选择数据表、点击列标签控制导出字段、输入行筛选关键词；点表头排序、双击重命名、拖动列标签 / 表头调序、拖表头右边缘调列宽。
5. 导出 Excel / CSV，或复制表格 / JSON；在 **更多 ▾ → 复制完整响应 / 复制接口地址**，在 **复制代码 ▾** 里复制 Python / cURL / fetch 可运行代码（默认脱敏，可附带 HttpOnly Cookie）。
6. 需要整表数据时点 **翻页抓取**：选择识别到的分页参数、起始值、步长与最多页数（可选每页间隔与「重复页也继续」），开始后自动循环请求并合并成新条目；页数填 1 即重放一次。再次打开面板会载入上次方案，点 **按方案抓取并导出** 可一键重抓并导出 Excel。
7. 找不到数据时，点顶栏「定位」，再点击页面上对应的文字 / 单元格，扩展会自动匹配接口与数据行。
8. 需要大屏时点展开图标；需要贴在页面上时点浮窗图标。
9. 多接口合并导出：勾选左侧方框或分组方框 →「导出所选为 Excel（多 Sheet）」。
10. 设置菜单里可：切换配色主题、开关脱敏 / Cookie / 刷新不丢、管理已屏蔽接口、按站点配置正则过滤规则、导出全部为 HAR、导入 HAR 文件。

> 捕获数据默认只保存在当前标签页内存：**刷新页面即开始新的一批**；开启「刷新不丢」后刷新会恢复同源捕获。最多保留 300 条，单条上限 12 MB。支持同源 / 跨域 iframe（子 frame 的响应会转发到顶层标签页统一汇总）。

## 代码生成与脱敏说明

- 生成 `import requests` + `requests.request(method, url, headers=..., json=... / data=..., timeout=30)`，并打印状态码与响应文本。
- **cURL**：生成可直接运行的 `curl 'URL' -X POST -H '...' --data-raw '...' --compressed`，单引号已转义。
- **fetch**：生成浏览器控制台 / Node 18+ 可运行的 `await fetch(...)` 片段。
- JSON 请求体自动转为 `json=payload`；表单 / 字符串体转为 `data=...`；Blob / ArrayBuffer / 文件等无法序列化时会留 TODO 注释。
- 生成代码时默认通过 `cookies` 权限读取接口域名的完整 Cookie（含 HttpOnly）并写入 `cookie` 头；可在设置里关闭。
- **脱敏默认开启**：复制 Python / cURL / fetch、复制表格 JSON / 完整响应、导出 HAR 时，`Authorization`、`Cookie`、`token`、`password`、`secret`、`api_key`、`sign` 等敏感字段值会被替换为 `[REDACTED:字段名]`。这是基于字段名的启发式匹配，不能保证覆盖所有敏感数据；分享前请自行检查。Excel / CSV 导出保持原始业务数据不变。

## 字段与导出规则

- 对象递归展开，路径用 `.` 连接；超过 6 层的对象整体存成 JSON 字符串；数组值存成 JSON 文本。
- 超过 2^53-1 的裸整数在解析时转为字符串保留原值；JSON 数字 → Excel 数值；布尔 → 布尔；字符串一律按文本写入，长 ID / 前导零不被改写；`=SUM(...)` 在 xlsx 中是纯文本，不会变成公式。
- 空值 / `null` 写成空单元格；行筛选只搜索当前可见列；排序与列顺序 / 别名在预览、Excel、CSV、复制、批量导出中一致生效。
- 单 Sheet 上限 1,048,575 行、16,384 列；超出截断。
- Excel 字体微软雅黑 9 号，数据垂直居中，表头水平居中，数值右对齐，斑马纹 + 细边框。

## 翻页抓取与 HAR 说明

- 分页参数从当前接口的 URL query、JSON 请求体、`application/x-www-form-urlencoded` 表单体中识别：页码类 `page / p / pageNum / pageNo / pageIndex / current / currentPage`，偏移类 `offset / start / skip / from`（步长优先取 `size / pageSize / limit / per_page` 等，否则用首页行数或 1）。
- 抓取时沿用原请求的方法、请求头与请求体（去掉 Cookie / Host / Content-Length / Origin / Referer / Accept-Encoding，Cookie 由浏览器 `credentials: 'include'` 自动携带）；响应中的大整数同样保真。
- 每页响应统一用 `analyzeText` 解析，所以 JSON、HTML 表格、HTML 片段 + 尾部 JSON 的混合响应都能按数据表路径逐页取行并合并。
- 每页请求之间默认等待 300ms（可在面板调整 0–5000ms）；单页网络错误或 HTTP 5xx / 429 / 408 自动重试 2 次（间隔 500ms、800ms），仍失败则计数并跳过该页继续抓取（连续 3 页失败停止），最终状态会显示「失败 N 页」。4xx 不重试。
- 自动停止条件：空页、整页签名与前面某页重复（行数 + 首行 / 中间行 / 末行 + 列名哈希；勾选「重复页也继续」可忽略）、页码模式下后一页行数少于首页、达到最多页数（上限 100）或手动取消。
- 合并结果作为新的本地条目出现在列表里，标记「合并 N 页」，与普通条目一样选表、筛选、导出 Excel；该接口已保存的选表 / 列顺序 / 别名 / 隐藏列 / 行筛选会沿用到合并条目；HAR 导入的条目标记「HAR」。
- 抓取方案按接口路径持久保存（翻页参数、起始、步长、页数、每页数量、间隔、重复页继续）；行筛选也随接口配置持久保存。
- HAR 导出包含捕获到的请求头 / 请求体与响应原文，遵循脱敏开关；HAR 导入支持 JSON / HTML 表格响应，不依赖当前页面连接。

## 已知限制

- 捕获不到：内联 JSON、JSONP、WebSocket、Web Worker / Service Worker 内发出的请求；非文本二进制响应（`application/octet-stream`、图片、音视频、字体、SSE、JS、CSS）按响应头跳过。
- `XMLHttpRequest` 且 `responseType = 'json'` 时浏览器已完成解析，超过 2^53 的整数无法还原；`responseType = '' / 'text' / 'blob' / 'arraybuffer'` 与 `fetch` 走原文解析可保真。
- 翻页抓取支持 JSON、HTML 表格与混合响应；需要接口允许扩展直接请求（依赖登录态时由浏览器自动带 Cookie）；不支持需要动态签名的翻页参数。
- 翻页合并条目与 HAR 导入条目保存在当前面板内存中，关闭 / 刷新面板后消失（可先导出 Excel 或 HAR）。
- 「刷新不丢」只在同一标签页、同源刷新时恢复；导航到新地址、关闭标签页、点击「清空」或关闭开关都会清除；最多保存 300 条 / 120 MB。
- 脱敏基于字段名启发式匹配，URL 中非敏感名的签名参数、字符串正文里的凭据可能不会被替换，分享前请人工检查。
- 点选定位是基于文本匹配，不是 DOM 与 JSON 的精确绑定；重复文本可能匹配到多个接口，默认选最新 / 得分最高者。
- 归类忽略 query；同 URL 去重比较「方法 + 完整 URL」，不会合并不同 query 的翻页。
- 捕获数据默认不跨刷新持久化；字段 / 数据表 / 列顺序 / 别名 / 列宽 / 排序 / 行筛选 / 翻页抓取方案 / 收藏 / 去重 / 过滤规则 / 脱敏等偏好持久化。
- 代码生成为最佳 effort 复现，浏览器自动添加的部分头、文件上传等可能需要手动补充；`fetch` 代码在浏览器控制台运行时会受目标站 CORS 限制。
- HAR 导入只解析 `response.content.text`（含 base64 解码），不还原二进制响应体。

## 项目结构

```
apisheet/
├── manifest.json          # MV3 清单（sidePanel / storage / clipboardWrite / cookies）
├── src/
│   ├── main-world.js      # 包装 fetch / XHR，记录请求头/体与 JSON / blob / arraybuffer 响应
│   ├── content.js         # 分批解析（大整数保真）、探表、去重、浮窗注入、点选定位、持久化缓存
│   ├── background.js      # 角标 + Side Panel + IndexedDB 会话持久化
│   ├── flatten.js         # 探测表、扁平化、大整数无损解析、CSV / TSV / JSON
│   ├── sanitize.js        # 敏感字段脱敏（请求头 / URL / 请求体 / JSON）
│   ├── har.js             # HAR 1.2 导出 / 导入
│   ├── xlsx.js            # 零依赖 XLSX（微软雅黑 9 号 / 垂直居中 / 斑马纹 / DEFLATE）
│   ├── export-worker.js   # 独立线程生成并压缩 Excel
│   ├── python.js          # 生成 Python requests / cURL / fetch 代码
│   ├── popup.html/css/js  # Side Panel / 浮窗 / 大屏共用界面
│   └── icons/
├── docs/                  # 界面截图
├── test/                  # 测试页、服务器、单元测试、端到端脚本
├── LICENSE                # MIT
├── CHANGELOG.md
└── README.md
```

## 测试

```bash
cd test
npm install
pip install openpyxl
node unit.mjs
CHROME_PATH=/path/to/chromium node e2e.mjs
CHROME_PATH=/path/to/chromium node e2e-v16.mjs
CHROME_PATH=/path/to/chromium node e2e-parsing.mjs
CHROME_PATH=/path/to/chromium node e2e-iframe.mjs
CHROME_PATH=/path/to/chromium node e2e-v173.mjs
CHROME_PATH=/path/to/chromium node e2e-v19.mjs
```

- `unit.mjs`：大整数保真、脱敏、cURL / fetch、HAR 导出导入的纯函数单元测试。
- `e2e.mjs` 验证 **65 项**：捕获与归类（含 HTML 表格）、全部展开 / 全部收起、按接口 / 按时间切换、搜索、字段记忆、行筛选、空列隐藏、Excel 字体 / 字号 / 垂直居中 / 压缩、批量多 Sheet、单条删除、同完整 URL 与同接口路径去重、收藏持久化 / 只看收藏 / 收藏置顶 / 清除收藏、点选定位、Python 代码、页面浮窗、窄屏响应式、暂停 / 继续、清空与角标。
- `e2e-v19.mjs` 验证 **17 项**：HTML 表格响应翻页合并与导出、混合响应翻页、每页间隔生效、失败页自动重试、失败页跳过继续、整页签名判重与「重复页也继续」、行筛选按接口记忆并在面板刷新后恢复、抓取方案持久保存 / 回填 / 「按方案抓取并导出」与清除记忆。
- `e2e-v173.mjs` 验证 **10 项**：屏蔽接口（移除、持久化、取消）、识别 URL / 表单体每页数量参数、改每页数量重新发包、改每页数量后翻页合并。
- `e2e-iframe.mjs` 验证 **4 项**：同源 iframe、跨域 iframe 内的接口捕获、数据表预览与来源标注。
- `e2e-parsing.mjs` 验证 **13 项**：HTML 表格表头识别、混合响应（`text/html` 与 `text/plain`）、空模板表跳过 + 尾部 JSON 单条记录、键值映射展开、Excel 导出与「完整响应」复制。
- `e2e-v16.mjs` 验证 **33 项**：大整数保真、XHR blob / arraybuffer、HttpOnly Cookie、脱敏开关、cURL / fetch、列排序 / 重命名 / 拖动调序 / 列宽记忆、翻页合并（URL query 与 JSON body）、HAR 导出导入、站点正则过滤规则、刷新不丢持久化。

> Chrome 137+ 正式版禁用 `--load-extension`，自动化测试请用 Chromium / Chrome for Testing 并通过 `CHROME_PATH` 指定；日常「加载已解压」不受影响。

## 隐私

扩展申请 `clipboardWrite`、`storage`、`sidePanel`、`cookies` 与 `<all_urls>` 主机权限。没有网络请求、统计或远程代码。接口响应、请求头 / 体默认只存在页面和扩展内存中，刷新或关闭标签页即清空；开启「刷新不丢」后，当前标签页同源捕获会存入扩展自己的 IndexedDB，关闭开关 / 清空 / 关闭标签页 / 导航到新地址即删除。`cookies` 权限仅用于在复制代码时读取当前接口域名的 Cookie（含 HttpOnly），可在设置里关闭。持久化的偏好只有接口路径、数据表路径、隐藏列名、列顺序 / 别名 / 列宽 / 排序、行筛选、翻页抓取方案（分页参数 / 页数 / 每页数量 / 间隔）、收藏接口、去重开关、过滤规则与脱敏 / Cookie / 持久化开关。导出的 Excel / Python 代码可能包含业务数据或凭据，转交他人前请脱敏。

## 贡献

欢迎提 Issue 和 PR：新功能、Bug 修复、兼容性反馈都可以。提交前请先跑一遍 `test/unit.mjs` 与两个端到端脚本，并保持「纯本地、零远程代码、零网络请求」的原则。

## 许可

[MIT](LICENSE) © 2026 TechEden