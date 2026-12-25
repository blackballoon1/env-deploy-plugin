// Adapted from model-acceptance-test-report 1.2.1 by huanghuancai (MIT).
export const acceptanceStyle=`
  /* ===== 设计系统：唯一一份 CSS（不要重复粘贴） ===== */
  :root{--ink:#12161f;--muted:#5b6472;--line:#e3e7ee;--bg:#f6f7fb;--card:#fff;
    --ok:#12a150;--bad:#d92d20;--warn:#b54708;--skip:#667085;--brand:#1f4dd8}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
    line-height:1.62;font-size:14.5px}
  .wrap{max-width:1180px;margin:0 auto;padding:34px 26px 80px}
  header.hero{background:linear-gradient(135deg,#0f1c3f 0%,#1f4dd8 62%,#2f7cf6 100%);
    color:#fff;border-radius:18px;padding:34px 36px;box-shadow:0 18px 40px rgba(20,40,90,.18)}
  .hero h1{margin:0 0 6px;font-size:27px;letter-spacing:.4px}
  .hero .sub{opacity:.86;font-size:14px}
  .hero .meta{display:flex;flex-wrap:wrap;gap:10px 26px;margin-top:18px;font-size:12.5px;opacity:.92}
  .hero .meta b{font-weight:600}
  .verdict{display:inline-flex;align-items:center;gap:8px;margin-top:18px;padding:8px 16px;
    border-radius:999px;font-weight:600;font-size:14px;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.35)}
  .verdict-bad{background:#fee4e2;color:#912018;border-color:#fda29b}
  .verdict-warn{background:#fef0c7;color:#93370d;border-color:#fec84b}
  .verdict-ok{background:#d1fadf;color:#05603a;border-color:#75e0a7}
  .docref{margin-top:16px;padding:9px 14px;border-radius:10px;background:rgba(255,255,255,.10);
    border:1px solid rgba(255,255,255,.24);font-size:12.8px;display:inline-block}
  .docref a{color:#dfe9ff;text-decoration:underline;text-underline-offset:2px}
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;margin:22px 0 6px}
  .kpi{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px}
  .kpi .n{font-size:26px;font-weight:700;line-height:1.15}
  .kpi .l{color:var(--muted);font-size:12.5px;margin-top:2px}
  .kpi.ok .n{color:var(--ok)}.kpi.bad .n{color:var(--bad)}.kpi.warn .n{color:var(--warn)}
  section.card{background:var(--card);border:1px solid var(--line);border-radius:16px;
    padding:26px 28px;margin:20px 0;box-shadow:0 1px 2px rgba(16,24,40,.04)}
  h2{font-size:19px;margin:0 0 14px;padding-left:12px;border-left:4px solid var(--brand);line-height:1.3}
  h3{font-size:15.5px;margin:22px 0 8px;color:#1d2433}
  h3.sec{margin-top:26px;padding-left:10px;border-left:3px solid var(--ok)}
  p{margin:8px 0}
  .lede{color:var(--muted)}
  table{width:100%;border-collapse:collapse;margin:10px 0 4px;font-size:13.2px}
  th,td{border-bottom:1px solid var(--line);padding:9px 10px;text-align:left;vertical-align:top}
  th{background:#f2f4f9;font-weight:600;color:#2a3140;white-space:nowrap}
  tr:last-child td{border-bottom:none}
  td{overflow-wrap:anywhere}
  td.mono,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.2px}
  .badge{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}
  .badge.ok{background:#d1fadf;color:#05603a}
  .badge.bad{background:#fee4e2;color:#912018}
  .badge.warn{background:#fef0c7;color:#93370d}
  .badge.skip{background:#eaecf0;color:#475467}
  .tsum{background:#f5faf7;border:1px solid #cfe9d8;border-radius:10px;padding:12px 16px;margin:8px 0 6px;color:#2f3b46;font-size:13.2px;line-height:1.85}
  .tsum b{color:#0f6b3e}
  .docq{background:#f7f9fc;border-left:4px solid #2f7cf6;border-radius:0 8px 8px 0;padding:10px 14px;margin:10px 0 14px;color:#3b4453;font-size:12.8px;line-height:1.7}
  .docq b{color:#1f3a6b}
  .note{background:#f8fafc;border:1px dashed #cbd5e1;border-radius:12px;padding:12px 16px;color:#475467;font-size:13px;margin:12px 0}
  .issue{border-left:4px solid var(--bad);background:#fff8f7;border-radius:0 12px 12px 0;padding:12px 16px;margin:10px 0}
  .issue.warn{border-left-color:var(--warn);background:#fffcf4}
  .issue h4{margin:0 0 4px;font-size:14px}
  .issue .id{color:var(--muted);font-size:12px}
  .issue p{margin:4px 0}
  .tag{display:inline-block;background:#eef2ff;color:#2b47b8;border-radius:6px;padding:1px 7px;font-size:11.5px;margin-right:6px}
  .overview{display:flex;flex-wrap:wrap;gap:26px;align-items:center}
  .overview .text{flex:1 1 460px;min-width:300px}
  .donut{width:150px;height:150px}
  .donut-num{font-size:26px;font-weight:700;fill:#101828}
  .donut-sub{font-size:11px;fill:#667085}
  .grid2{display:grid;grid-template-columns:1fr 1fr;gap:18px}
  @media (max-width:860px){.grid2{grid-template-columns:1fr}}
  .bar{background:#eef1f7;border-radius:999px;height:9px;overflow:hidden;min-width:110px}
  .bar>span{display:block;height:100%;background:linear-gradient(90deg,#2f7cf6,#12a150)}
  ul.tips{margin:6px 0 0 18px;padding:0}ul.tips li{margin:5px 0}
  details{margin:8px 0 2px}
  details summary{cursor:pointer;color:var(--brand);font-size:12.8px;user-select:none}
  pre.code{background:#0f172a;color:#d6e2f5;border-radius:10px;padding:14px 16px;font-size:12px;line-height:1.6;overflow:auto;white-space:pre;margin:10px 0}
  pre.evidence{background:#0f172a;color:#d6e2f5;border-radius:10px;padding:12px 14px;font-size:11.6px;line-height:1.55;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;max-height:520px;margin:8px 0 0}
  footer{margin-top:30px;color:var(--muted);font-size:12.3px;text-align:center}
  @media print{body{background:#fff}.card{box-shadow:none;break-inside:avoid}header.hero{box-shadow:none}details{display:block}}
`
