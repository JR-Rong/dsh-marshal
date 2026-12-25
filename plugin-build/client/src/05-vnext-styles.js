    const marshalVnextCss = `
.mv-scope,.mv-entry {
  --mv-light-surface:#fff; --mv-dark-surface:#1c1f25;
  --mv-light-layer:#f2f4f8; --mv-dark-layer:#292d35;
  --mv-light-text:#171b22; --mv-dark-text:#f5f5f7;
  --mv-light-muted:#565e6d; --mv-dark-muted:#b7bfcc;
  --mv-light-accent:#0064d9; --mv-dark-accent:#70b4ff;
  --mv-light-danger:#b82222; --mv-dark-danger:#ff9292;
  --mv-light-success:#167640; --mv-dark-success:#72dba2;
  --dsw-alias-marshal-surface:var(--dsw-bg-card-elevated,light-dark(var(--mv-light-surface),var(--mv-dark-surface)));
  --dsw-alias-marshal-layer:var(--dsw-bg-module,light-dark(var(--mv-light-layer),var(--mv-dark-layer)));
  --dsw-alias-marshal-text:var(--dsw-alias-label-primary,light-dark(var(--mv-light-text),var(--mv-dark-text)));
  --dsw-alias-marshal-muted:var(--dsw-alias-label-secondary,light-dark(var(--mv-light-muted),var(--mv-dark-muted)));
  --dsw-alias-marshal-border:color-mix(in srgb,var(--dsw-alias-marshal-text) 15%,transparent);
  --dsw-alias-marshal-hover:var(--dsw-alias-interactive-bg-hover,color-mix(in srgb,currentColor 8%,transparent));
  --dsw-alias-marshal-accent:light-dark(var(--mv-light-accent),var(--mv-dark-accent));
  --dsw-alias-marshal-danger:var(--dsw-alias-state-error-primary,light-dark(var(--mv-light-danger),var(--mv-dark-danger)));
  --dsw-alias-marshal-success:light-dark(var(--mv-light-success),var(--mv-dark-success));
  --dsw-alias-marshal-tint:color-mix(in srgb,var(--dsw-alias-marshal-accent) 12%,transparent);
  --dsw-alias-marshal-shadow:var(--dsw-shadow-md,0 6px 20px #0f111524);
  --mv-xs:4px; --mv-sm:8px; --mv-md:12px; --mv-lg:16px; --mv-xl:24px;
  --mv-radius:12px; --mv-pill:999px; --mv-control:30px; --mv-avatar-size:28px;
  --mv-font-small:12px; --mv-font:13px; --mv-font-title:14px; --mv-weight:600; --mv-leading:1.5;
  --mv-float-width:360px; --mv-float-top:max(64px,var(--dsh-frame-overlay-top,0px));
  --mv-composer-clearance:120px; --mv-float-z:30; --mv-breath:2.8s;
  color-scheme:light;
}
[data-ds-dark-theme] :is(.mv-scope,.mv-entry),[data-theme="dark"] :is(.mv-scope,.mv-entry){color-scheme:dark}
:root[data-ds-theme-source] :is(.mv-scope,.mv-entry){color-scheme:inherit}
@media(prefers-color-scheme:dark){
  :root:not([data-ds-theme-source],[data-theme="light"]) body:not([data-ds-light-theme],[data-theme="light"]) :is(.mv-scope,.mv-entry){color-scheme:dark}
}
.mv-scope{color:var(--dsw-alias-marshal-text);font-size:var(--mv-font);line-height:var(--mv-leading)}
.mv-entry,.mv-line,.mv-actions{display:flex;align-items:center;gap:var(--mv-sm);min-width:0}
.mv-entry{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;flex:none}
/* A panellist entry is one positioned row holding [glyph][label], so the count
   anchors to that row: it rides the sidebar's trailing edge instead of the glyph. */
.mv-entry .mv-badge{position:absolute;z-index:1;inset-block-start:50%;inset-inline-end:6px;transform:translateY(-50%);min-width:18px;box-sizing:border-box;text-align:center;line-height:1.45;pointer-events:none;transition:opacity .12s}
/* The host shows its unpin button in that same trailing slot on hover/focus:
   step the count aside so the two never stack. */
[class*="panelEntry"]:is(:hover,:focus-within) .mv-entry .mv-badge{opacity:0}
/* Collapsed rail: the 36px tile has no trailing slot, so pin the count to its corner. */
[class*="panelEntry"]:not([class*="panelEntryWide"]) .mv-entry .mv-badge{inset-block-start:0;inset-inline-end:0;transform:none;min-width:16px;font-size:10px;line-height:16px;padding-inline:3px}
[class*="panelEntry"]:not([class*="panelEntryWide"]):is(:hover,:focus-within) .mv-entry .mv-badge{opacity:1}
.mv-badge,.mv-model{font-size:var(--mv-font-small);border-radius:var(--mv-pill);padding-inline:var(--mv-xs)}
.mv-badge{color:var(--dsw-alias-marshal-danger);background:var(--dsw-alias-marshal-surface);font-weight:var(--mv-weight);box-shadow:0 0 0 1px var(--dsw-alias-marshal-border)}
.mv-model{color:var(--dsw-alias-marshal-muted);background:var(--dsw-alias-marshal-layer);display:block;width:fit-content;max-width:100%;box-sizing:border-box}
/* Tone palette: one variable drives lane dots, card rails, chips and incident cards,
   so a lane reads the same colour in the board, the drawer and the monitor. */
:is(.mv-scope,.mv-entry) [data-tone="queued"]{--mv-tone:#4e93e8}
:is(.mv-scope,.mv-entry) [data-tone="running"]{--mv-tone:#2ea36a}
:is(.mv-scope,.mv-entry) [data-tone="review"]{--mv-tone:#d08a2a}
:is(.mv-scope,.mv-entry) [data-tone="failed"]{--mv-tone:#cf5f7a}
:is(.mv-scope,.mv-entry) [data-tone="done"]{--mv-tone:#4a9fb5}
:is(.mv-scope,.mv-entry) [data-tone="critical"]{--mv-tone:#cf5f7a}
:is(.mv-scope,.mv-entry) [data-tone="warning"]{--mv-tone:#d08a2a}
:is(.mv-scope,.mv-entry) [data-tone="info"]{--mv-tone:#4e93e8}
:is(.mv-scope,.mv-entry) [data-tone="memory"]{--mv-tone:#b456c8}
:is(.mv-scope,.mv-entry) [data-tone="neutral"]{--mv-tone:#8b93a1}
.mv-lane-head{display:flex;align-items:center;gap:var(--mv-xs);margin:0 0 var(--mv-xs);font-size:var(--mv-font-title)}
.mv-tone-dot{flex:none;width:8px;height:8px;border-radius:var(--mv-pill);background:var(--mv-tone,var(--dsw-alias-marshal-muted));box-shadow:0 0 0 3px color-mix(in srgb,var(--mv-tone,transparent) 20%,transparent)}
.mv-tone-count{margin-inline-start:auto;color:var(--dsw-alias-marshal-muted);font-size:var(--mv-font-small);font-variant-numeric:tabular-nums}
.mv-agent-card[data-tone]{border-inline-start:3px solid var(--mv-tone,var(--dsw-alias-marshal-border));background:linear-gradient(180deg,color-mix(in srgb,var(--mv-tone,transparent) 8%,var(--dsw-alias-marshal-surface)),var(--dsw-alias-marshal-surface) 68%)}
.mv-tone-chip{display:inline-flex;align-items:center;gap:var(--mv-xs);max-width:100%;box-sizing:border-box;border-radius:var(--mv-pill);padding:2px var(--mv-sm);font-size:var(--mv-font-small);line-height:1.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--mv-tone,var(--dsw-alias-marshal-muted));border:1px solid color-mix(in srgb,var(--mv-tone,var(--dsw-alias-marshal-muted)) 42%,transparent);background:color-mix(in srgb,var(--mv-tone,var(--dsw-alias-marshal-muted)) 15%,transparent)}
.mv-tone-chip[data-solid="true"]{font-weight:var(--mv-weight);background:color-mix(in srgb,var(--mv-tone,var(--dsw-alias-marshal-danger)) 24%,transparent)}
.mv-metric[data-tone]{border-inline-start:3px solid var(--mv-tone,var(--dsw-alias-marshal-border));padding-inline-start:var(--mv-sm)}
.mv-metric dd{margin:0;font-size:calc(var(--mv-font) + 3px);font-weight:var(--mv-weight);font-variant-numeric:tabular-nums}
.mv-tag-row{display:flex;flex-wrap:wrap;gap:var(--mv-xs);align-items:center;min-width:0}
.mv-toolbar-group{gap:var(--mv-xs);padding:3px;border-radius:calc(var(--mv-radius) - 2px);background:color-mix(in srgb,currentColor 4%,transparent);border:1px solid var(--dsw-alias-marshal-border)}
.mv-toolbar-group .mv-btn{border-color:transparent;min-height:calc(var(--mv-control) - 4px)}
.mv-memory-page{
  display:flex;flex:1;min-width:0;min-height:0;flex-direction:column;overflow:auto;
  container:mv-memory / inline-size;--memory-rule:1px solid var(--dsw-alias-marshal-border);
  --memory-blue:var(--dsw-alias-marshal-accent);--memory-muted:var(--dsw-alias-marshal-muted)
}
.mv-memory-page>*{flex-shrink:0}
.mv-memory-tools,.mv-memory-actions,.mv-memory-search,.mv-segment{display:flex;align-items:center;gap:4px;max-width:100%;box-sizing:border-box}
.mv-memory-tools{flex-wrap:wrap;gap:8px 12px;padding:14px 16px 0}
.mv-memory-views{padding-block:10px 12px;border-bottom:var(--memory-rule)}
.mv-memory-tools button,.mv-memory-hud button{
  display:inline-flex;flex:none;align-items:center;justify-content:center;gap:5px;
  font:inherit;font-size:13px;font-weight:500;white-space:nowrap;color:inherit;
  cursor:pointer;min-height:30px;padding:4px 10px;border:0;border-radius:8px;background:transparent
}
.mv-memory-actions{flex-wrap:wrap;color:var(--memory-muted)}
.mv-memory-actions:empty{display:none}
.mv-memory-tools button:hover{background:var(--dsw-alias-marshal-hover)}
.mv-memory-tools .mv-memory-new,.mv-memory-actions button:is([aria-pressed=true],[aria-expanded=true]){color:var(--memory-blue);background:var(--dsw-alias-marshal-tint)}
.mv-memory-tools .mv-memory-new:hover{background:color-mix(in srgb,var(--memory-blue) 20%,transparent)}
.mv-memory-tools button:focus-visible,.mv-memory-hud button:focus-visible,.mv-memory-row:focus-visible{outline:2px solid var(--memory-blue);outline-offset:-2px}
.mv-segment,.mv-memory-search,.mv-scope-pick{padding:3px;border-radius:11px;background:var(--dsw-alias-marshal-layer);color:var(--memory-muted)}
.mv-segment{gap:2px;overflow:auto;scrollbar-width:thin}
.mv-segment button:is([aria-selected=true],[aria-pressed=true]){background:var(--dsw-alias-marshal-surface);box-shadow:0 1px 4px #0002;color:var(--dsw-alias-marshal-text);font-weight:600}
.mv-scope-pick{height:36px;min-width:95px;max-width:180px;border:0;padding-inline:8px;color:inherit;font:inherit}
.mv-memory-engine{font-size:12px;color:var(--dsw-alias-marshal-success)}
.mv-memory-search{flex:1 1 200px;max-width:300px;margin-inline-start:auto;padding-inline-start:10px}
.mv-memory-search:focus-within{box-shadow:0 0 0 2px var(--memory-blue)}
.mv-memory-search input{min-width:0;flex:1;border:0;outline:none;background:none;color:var(--dsw-alias-marshal-text);font:inherit}
.mv-memory-search input::placeholder{color:var(--memory-muted)}
.mv-memory-search button{color:var(--memory-blue)}
.mv-memory-views .mv-memory-meta{margin-inline-start:auto}
.mv-memory-sync{border-inline-start:var(--memory-rule);padding-inline-start:8px}
.mv-memory-workbench{display:flex;flex:1 0 320px;min-width:0;min-height:0;box-sizing:border-box;padding:14px 16px 16px;gap:12px}
.mv-memory-page .mv-tone-chip{color:color-mix(in srgb,var(--mv-tone) 30%,var(--dsw-alias-marshal-text));border-color:transparent}
.mv-memory-detail{flex:none;display:flex;flex-direction:column;gap:var(--mv-sm);width:min(320px,100%);box-sizing:border-box;overflow:auto;padding:var(--mv-md);border:1px solid var(--dsw-alias-marshal-border);border-radius:var(--mv-radius);background:var(--dsw-alias-marshal-surface);box-shadow:var(--dsw-alias-marshal-shadow)}
.mv-memory-head{display:grid;gap:calc(var(--mv-xs) + 2px);padding-block-end:var(--mv-sm);border-block-end:1px solid var(--dsw-alias-marshal-border)}
.mv-memory-title{margin:0;font-size:calc(var(--mv-font-title) + 2px);line-height:1.35;overflow-wrap:anywhere}
.mv-memory-meta{font-size:var(--mv-font-small);color:var(--dsw-alias-marshal-muted);font-variant-numeric:tabular-nums}
.mv-memory-cue{padding:var(--mv-xs) var(--mv-sm);border-radius:var(--mv-sm);font-size:var(--mv-font-small);color:var(--dsw-alias-marshal-muted);background:var(--dsw-alias-marshal-layer);border-inline-start:2px solid var(--dsw-alias-marshal-accent);overflow-wrap:anywhere}
.mv-memory-body{margin:0;white-space:pre-wrap;font-size:var(--mv-font);line-height:1.7;overflow-wrap:anywhere}
.mv-memory-conflict{display:grid;gap:var(--mv-sm);padding:var(--mv-sm);border-radius:var(--mv-radius);background:color-mix(in srgb,#d08a2a 12%,var(--dsw-alias-marshal-surface));border:1px solid color-mix(in srgb,#d08a2a 38%,transparent)}
.mv-memory-conflict p{margin:0;font-size:var(--mv-font-small)}
.mv-memory-list{flex:none;display:flex;flex-direction:column;width:min(268px,34%);min-height:0;box-sizing:border-box;overflow:hidden;border:1px solid var(--dsw-alias-marshal-border);border-radius:var(--mv-radius);background:var(--dsw-alias-marshal-surface)}
.mv-memory-list-head{display:flex;align-items:center;justify-content:space-between;gap:var(--mv-xs);padding:var(--mv-md);border-block-end:1px solid var(--dsw-alias-marshal-border);font-size:var(--mv-font-small);color:var(--dsw-alias-marshal-muted);font-variant-numeric:tabular-nums}
.mv-memory-list-body{flex:1;min-height:0;overflow:auto;padding:var(--mv-xs);display:flex;flex-direction:column;gap:2px}
.mv-memory-row{display:grid;gap:3px;width:100%;box-sizing:border-box;text-align:left;font:inherit;color:inherit;cursor:pointer;padding:10px var(--mv-sm);border-radius:calc(var(--mv-radius) - 4px);border:1px solid transparent;background:transparent;transition:background .12s,border-color .12s}
.mv-memory-row:hover{background:var(--dsw-alias-marshal-hover)}
.mv-memory-row[data-active="true"]{background:var(--dsw-alias-marshal-tint);border-color:transparent;color:var(--memory-blue)}
.mv-memory-row-title{font-size:var(--mv-font);font-weight:500;line-height:1.48;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.mv-memory-row-meta{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-marshal-muted);font-variant-numeric:tabular-nums}
.mv-memory-canvas-shell{flex:1;min-width:0;min-height:0;container:mv-map / inline-size;position:relative;border-radius:14px;overflow:hidden;border:var(--memory-rule)}
.mv-memory-hud{
  position:absolute;bottom:12px;inset-inline:12px;z-index:2;pointer-events:none;
  display:flex;justify-content:space-between;align-items:end;gap:8px;--hud-bg:var(--dsw-alias-marshal-surface)
}
.mv-memory-canvas-shell[data-mode="3d"] .mv-memory-hud{--hud-bg:#101b31;color:#eef4ff;--memory-blue:#89c5ff}
.mv-memory-hud-bar{
  display:flex;align-items:center;gap:2px;min-width:0;pointer-events:auto;padding:3px 4px;border-radius:12px;
  overflow-x:auto;scrollbar-width:thin;backdrop-filter:blur(16px);font-variant-numeric:tabular-nums;
  background:color-mix(in srgb,var(--hud-bg) 84%,transparent);border:1px solid color-mix(in srgb,currentColor 13%,transparent);box-shadow:0 2px 10px #0001
}
.mv-memory-hud-bar:last-child{flex:none}
.mv-kind-picker{display:none}
@container mv-map (max-width:715px){
  .mv-kind-legend{display:none}
  .mv-kind-picker{display:block;pointer-events:auto;min-width:0;height:36px;padding:0 8px;border:var(--memory-rule);border-radius:11px;font:inherit;color:inherit;background:var(--hud-bg)}
}
.mv-memory-hud button{padding:3px 8px;font-size:12px;min-height:28px}
.mv-memory-hud button[aria-label]{font-size:16px;min-width:28px;padding:0}
.mv-memory-hud button:hover{background:color-mix(in srgb,currentColor 9%,transparent)}
.mv-memory-hud button[aria-pressed=true]{color:var(--memory-blue);background:color-mix(in srgb,currentColor 15%,transparent)}
.mv-zoom{font-size:12px;text-align:center;min-width:42px}
@container mv-memory (max-width:1080px){
  .mv-memory-workbench:has(.mv-memory-detail) .mv-memory-list{display:none}
  .mv-memory-list{width:224px}
  .mv-memory-views .mv-memory-meta{order:1}
  .mv-memory-sync{margin-inline-start:auto;border:none}
}
@container mv-memory (max-width:760px){
  .mv-memory-views,.mv-memory-tools{padding-inline:10px;gap:6px}
  .mv-memory-tools button{font-size:12px;padding-inline:7px}
  .mv-memory-search{max-width:none}
  .mv-memory-workbench{flex-direction:column;gap:8px;padding:10px}
  .mv-memory-workbench:has(.mv-memory-list){flex-basis:460px}
  .mv-memory-list{width:100%;max-height:134px}
  .mv-memory-list-head{padding:5px 10px}
  .mv-memory-workbench:has(.mv-memory-detail){flex-basis:630px}
  .mv-memory-detail{width:100%;max-height:300px}
  .mv-memory-sync{padding:0}
}
.mv-stack,.mv-sections,.mv-agent-card{display:grid;gap:var(--mv-sm);min-width:0}
.mv-sections{padding:var(--mv-sm) var(--mv-md)}
.mv-session-actions{flex:1;min-width:0}.mv-native-session{display:flex;align-items:center;gap:var(--mv-xs);min-width:0}
.mv-agent-card,.mv-mini{margin-block:var(--mv-xs);padding:var(--mv-sm);border:1px solid var(--dsw-alias-marshal-border);border-radius:var(--mv-radius);background:var(--dsw-alias-marshal-surface)}
.mv-agent-card[data-compact="true"]{justify-items:center;padding:var(--mv-xs)}
.mv-agent-card[data-compact="true"] .mv-agent-main{flex-direction:column;gap:var(--mv-xs)}
.mv-agent-row{gap:var(--mv-xs)}
.mv-agent-main{display:flex;align-items:center;gap:var(--mv-sm);min-width:0}
.mv-agent-open{display:flex;align-items:center;gap:var(--mv-sm);flex:1;min-width:0;padding:var(--mv-xs);margin:calc(-1 * var(--mv-xs));border:0;border-radius:var(--mv-sm);background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer}
.mv-agent-open:hover:not(:disabled){background:var(--dsw-alias-marshal-hover)}
.mv-agent-open:disabled{cursor:default;-webkit-text-fill-color:currentColor}
.mv-agent-open:focus-visible{outline:2px solid var(--dsw-alias-marshal-accent);outline-offset:1px}
.mv-agent-lines{display:grid;gap:2px;min-width:0}
.mv-agent-card[data-compact="true"] .mv-actions{flex-direction:column;justify-content:center;gap:var(--mv-xs)}
.mv-copy{min-width:0;flex:1}.mv-truncate{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.mv-muted{color:var(--dsw-alias-marshal-muted);font-size:var(--mv-font-small)}
.mv-btn,.mv-row{box-sizing:border-box;display:inline-flex;align-items:center;gap:var(--mv-xs);min-height:var(--mv-control);padding:var(--mv-xs) var(--mv-sm);border:1px solid var(--dsw-alias-marshal-border);border-radius:var(--mv-radius);background:transparent;color:inherit;font:inherit;cursor:pointer}
.mv-btn:hover:not(:disabled),.mv-row:hover:not(:disabled){background:var(--dsw-alias-marshal-hover)}
.mv-btn:focus-visible,.mv-row:focus-visible,.mv-field:focus-visible{outline:2px solid var(--dsw-alias-marshal-accent);outline-offset:1px}
.mv-btn:disabled,.mv-row:disabled{opacity:.6;cursor:default}
.mv-icon-button{justify-content:center;min-width:var(--mv-control);padding:var(--mv-xs)}
.mv-row{width:100%;border-color:transparent;text-align:start}.mv-section-label{font-weight:var(--mv-weight)}
.mv-row-list{list-style:none;margin:0;padding:0;padding-inline-start:var(--mv-sm)}
.mv-avatar{flex:none;display:grid;place-items:center;width:var(--mv-avatar-size);height:var(--mv-avatar-size);border-radius:var(--mv-pill);color:var(--dsw-alias-marshal-accent);background:var(--dsw-alias-marshal-tint);font-weight:var(--mv-weight)}
.mv-svg{flex:none}.mv-online{color:var(--dsw-alias-marshal-success)}.mv-danger{color:var(--dsw-alias-marshal-danger)}
/* Only the card and capsule take hits; neither is attached to the host composer. */
.mv-voice-dock{position:fixed;top:var(--mv-float-top);inset-inline-end:var(--mv-lg);z-index:var(--mv-float-z);width:min(var(--mv-float-width),calc(100vw - 2 * var(--mv-lg)));display:grid;justify-items:end;gap:var(--mv-sm)}
.mv-voice-dock,[data-shell-overlay]>.mv-voice-dock{pointer-events:none}
.mv-voice-dock>*{pointer-events:auto;box-sizing:border-box}
.mv-capsule,.mv-voice-panel,.mv-summary-card,.mv-drawer,.mv-dialog{background:var(--dsw-alias-marshal-surface);border:1px solid var(--dsw-alias-marshal-border);box-shadow:var(--dsw-alias-marshal-shadow)}
.mv-capsule{border-radius:var(--mv-pill);padding-inline:var(--mv-md)}
.mv-voice-panel,.mv-summary-card,.mv-drawer,.mv-dialog{width:100%;padding:var(--mv-md);border-radius:var(--mv-radius);overflow:auto}
.mv-voice-panel,.mv-summary-card{max-height:calc(100vh - var(--mv-float-top) - var(--mv-control) - var(--mv-sm) - var(--mv-composer-clearance));overscroll-behavior:contain}
.mv-summary-card{border-inline-start:3px solid var(--dsw-alias-marshal-accent)}
.mv-voice-title{font-size:var(--mv-font-title);margin:0}.mv-time{font-variant-numeric:tabular-nums}
.mv-voice-panel .mv-avatar[data-breathing="true"]{animation:mv-breath var(--mv-breath) ease-in-out infinite}
@keyframes mv-breath{50%{box-shadow:0 0 0 var(--mv-xs) var(--dsw-alias-marshal-tint)}}
@media(prefers-reduced-motion:reduce){.mv-voice-panel .mv-avatar[data-breathing]{animation:none}.mv-voice-meter-fill{transition:none}}
.mv-voice-meter{height:4px;width:100%;border-radius:var(--mv-pill);background:var(--dsw-alias-marshal-layer);overflow:hidden}
.mv-voice-meter-fill{height:100%;width:0;border-radius:var(--mv-pill);background:var(--dsw-alias-marshal-accent);transition:width 80ms linear}
.mv-voice-controls{display:flex;flex-wrap:wrap;align-items:center;gap:var(--mv-xs)}
.mv-voice-ptt{width:100%;justify-content:center;font-weight:var(--mv-weight)}
.mv-voice-ptt[aria-pressed="true"]{background:var(--dsw-alias-marshal-tint);border-color:var(--dsw-alias-marshal-accent);color:var(--dsw-alias-marshal-accent)}
.mv-voice-banner{padding:var(--mv-xs) var(--mv-sm);border-radius:var(--mv-sm);background:var(--dsw-alias-marshal-layer);border:1px solid var(--dsw-alias-marshal-border);display:flex;align-items:center;justify-content:space-between;gap:var(--mv-sm);font-size:var(--mv-font-small)}
.mv-voice-task-bar{display:grid;gap:2px;padding:var(--mv-xs) var(--mv-sm);border-radius:var(--mv-sm);background:var(--dsw-alias-marshal-layer);border:1px solid var(--dsw-alias-marshal-border);border-inline-start:3px solid var(--dsw-alias-marshal-accent);font-size:var(--mv-font-small)}
.mv-voice-task-bar[data-status="completed"]{border-inline-start-color:var(--dsw-alias-marshal-success)}
.mv-voice-task-bar[data-status="failed"]{border-inline-start-color:var(--dsw-alias-marshal-danger)}
.mv-voice-task-dot{flex:none;width:8px;height:8px;border-radius:var(--mv-pill);background:var(--dsw-alias-marshal-accent)}
.mv-voice-task-bar[data-status="running"] .mv-voice-task-dot{animation:mv-breath var(--mv-breath) ease-in-out infinite}
.mv-voice-task-bar[data-status="completed"] .mv-voice-task-dot{background:var(--dsw-alias-marshal-success)}
.mv-voice-task-bar[data-status="failed"] .mv-voice-task-dot{background:var(--dsw-alias-marshal-danger)}
.mv-voice-task-desc{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mv-field,.mv-transcript{box-sizing:border-box;width:100%;padding:var(--mv-sm);border-radius:var(--mv-radius);border:1px solid var(--dsw-alias-marshal-border);background:var(--dsw-alias-marshal-layer);color:inherit;font:inherit}
.mv-field{resize:vertical}.mv-transcript{max-height:calc(5 * var(--mv-xl));overflow:auto;overflow-wrap:anywhere;white-space:pre-wrap}
.mv-actions{flex-wrap:wrap}.mv-drawer{max-width:var(--mv-float-width);height:100%}.mv-dialog{max-width:var(--mv-float-width)}
.mv-room{display:flex;flex:1;flex-direction:column;gap:var(--mv-md);padding:var(--mv-lg);min-width:0;min-height:0;overflow:auto}
.mv-room-fill{display:flex;flex:1;min-height:0;min-width:0}.mv-room-log{flex:1;overflow:auto;min-height:0}
.mv-routed{flex:1;grid-template-rows:auto minmax(0,1fr);min-height:0}.mv-routed>header{padding:var(--mv-sm) var(--mv-md)}
.mv-room-message{padding:var(--mv-sm);margin-block-end:var(--mv-sm);background:var(--dsw-alias-marshal-layer);border-radius:var(--mv-radius);white-space:pre-wrap;overflow-wrap:anywhere}
.mv-task-pane{height:100%;box-sizing:border-box;padding:var(--mv-md);grid-template-rows:auto auto minmax(0,1fr) auto;overflow:auto;overflow-wrap:anywhere}
.mv-task-scroll{overflow:auto;align-content:start;min-height:calc(2 * var(--mv-control));overscroll-behavior:contain}
.mv-task-item{padding:var(--mv-sm);border:1px solid var(--dsw-alias-marshal-border);border-radius:var(--mv-radius)}
.mv-task-item[data-focused="true"],.mv-casual-card[aria-pressed="true"],.mv-chip[aria-pressed="true"],.mv-guidance-action{background:var(--dsw-alias-marshal-tint);border-color:var(--dsw-alias-marshal-accent)}
.mv-casual-card{font-weight:var(--mv-weight)}
.mv-chip{border-radius:var(--mv-pill)}
.mv-compact-field{width:auto;max-width:100%}
.mv-composer-dock{gap:var(--mv-xs);padding-inline:var(--mv-xs);font-size:var(--mv-font-small)}
.mv-composer-dock .mv-btn{border:0;min-height:var(--mv-xl)}
.mv-composer-dock .mv-truncate{max-width:50%}
/* The host gives this slot the entire conversation width, independently of the input card. */
.mv-direct-dock{
  box-sizing:border-box;flex:none;justify-content:center;align-self:center;margin:4px auto 7px;
  width:calc(100% - 2 * var(--dsh-composer-side-clearance,16px));max-width:var(--dsh-composer-card-max-width,912px);
  gap:6px;font-size:var(--mv-font);container:mv-dock / inline-size
}
.mv-direct-dock .mv-btn{justify-content:center;min-height:30px;max-width:100%;border-radius:9px;font-weight:500;gap:6px;overflow-wrap:anywhere}
.mv-direct-dock .mv-model{min-width:18px;text-align:center;font-variant-numeric:tabular-nums}
.mv-direct-dock .mv-guidance-action,.mv-direct-dock .mv-dock-owner svg{color:var(--dsw-alias-marshal-accent)}
.mv-dock-owner{display:flex;align-items:center;gap:5px;max-width:32%;padding-right:12px;border-right:1px solid var(--dsw-alias-marshal-border)}
.mv-dock-owner svg{flex:none}
.mv-direct-dock .mv-dock-owner .mv-truncate{max-width:none}
.mv-dock-call{position:relative;display:flex}
.mv-dock-tip{display:none;position:absolute;right:0;bottom:100%;white-space:nowrap;padding:6px 10px;border-radius:8px;font-size:12px;background:var(--dsw-alias-marshal-surface);box-shadow:var(--dsw-alias-marshal-shadow)}
.mv-dock-call:is(:hover,:focus-within) .mv-dock-tip{display:block}
.mv-direct-dock [role=status]{flex-basis:100%;text-align:center}
@container mv-dock (max-width:400px){
  .mv-direct-dock .mv-btn{padding-inline:5px;gap:3px;font-size:12px}
  .mv-dock-owner{padding-right:6px;max-width:22%}
}
.mv-direct,.mv-direct-pane,.mv-direct-body,.mv-direct-session{display:flex;flex:1;min-height:0;min-width:0}
.mv-direct{container:mv-direct / inline-size;overflow:hidden;--dsw-alias-brand-primary:var(--dsw-alias-marshal-accent)}
.mv-direct-pane,.mv-direct-session{flex-direction:column}
.mv-direct-session{isolation:isolate}
.mv-direct-body{position:relative;overflow:hidden}
.mv-direct-rail,.mv-direct-drawer{box-sizing:border-box;flex:none;display:flex;flex-direction:column;overflow:auto;background:color-mix(in srgb,var(--dsw-alias-marshal-layer) 43%,transparent)}
.mv-direct-rail{width:clamp(180px,19%,236px);gap:2px;padding:12px 10px;border-inline-end:1px solid var(--dsw-alias-marshal-border)}
.mv-rail-title{padding:4px 10px 8px;font-size:12px;color:var(--dsw-alias-marshal-muted);font-weight:600}
.mv-direct-rail button,.mv-recent-chat,.mv-history-actions button{display:flex;align-items:center;gap:9px;text-align:start;border:0;background:none;border-radius:10px;font:inherit;color:inherit;cursor:pointer;padding:8px 10px}
.mv-direct-rail button{width:100%;min-height:42px;flex:none}
.mv-direct-rail button:first-of-type{margin-bottom:5px}
.mv-direct-rail .mv-svg{margin-inline:4px;color:var(--dsw-alias-marshal-muted)}
.mv-direct-rail small{font-size:12px;color:var(--dsw-alias-marshal-muted);font-variant-numeric:tabular-nums}
.mv-direct-rail button:hover,.mv-recent-chat:hover,.mv-chat-record:hover,.mv-history-actions button:hover{background:var(--dsw-alias-marshal-hover)}
.mv-direct-rail button[aria-pressed=true],.mv-recent-chat[aria-current=true],.mv-direct-tools button[aria-pressed=true]{background:var(--dsw-alias-marshal-tint);color:var(--dsw-alias-marshal-accent);font-weight:600}
.mv-direct-head{display:flex;flex:none;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;padding:11px max(16px,calc((100% - 1152px)/2));border-bottom:1px solid var(--dsw-alias-marshal-border)}
.mv-direct-identity{display:flex;align-items:center;gap:10px;min-width:0;max-width:100%}
.mv-direct-identity strong{font-size:15px}
.mv-direct-role{flex:none;font-size:11px;font-weight:500;border-radius:6px;padding:1px 6px;background:var(--dsw-alias-marshal-layer);color:var(--dsw-alias-marshal-muted)}
.mv-direct-tools{display:flex;gap:4px;align-items:center;max-width:100%;overflow:auto;scrollbar-width:thin}
.mv-direct-tools .mv-btn{flex:none;white-space:nowrap;border:0;border-radius:8px;color:var(--dsw-alias-marshal-muted);font-weight:500}
.mv-direct-tools .mv-btn:focus-visible{outline-offset:-2px}
.mv-direct-drawer{width:296px;border-inline-start:1px solid var(--dsw-alias-marshal-border);padding:14px;gap:16px}
.mv-direct-drawer .mv-drawer-close{display:none}
.mv-managed-item{display:grid;gap:7px;min-width:0;border-bottom:1px solid var(--dsw-alias-marshal-border);padding:5px 2px 12px}
.mv-managed-item input{min-width:0}
.mv-recent-chat{display:grid;grid-template-columns:minmax(0,1fr);gap:2px}
.mv-chat-history{flex:1;overflow:auto;padding:8px max(12px,calc((100% - 1020px)/2))}
.mv-chat-record{display:flex;align-items:center;gap:12px;padding:14px 10px;cursor:pointer;border-radius:10px}
.mv-chat-record[data-editing]{cursor:default}
.mv-history-actions{display:flex;gap:2px}
.mv-history-actions button{padding:5px 9px;font-size:12px;color:var(--dsw-alias-marshal-muted)}
.mv-history-actions button:last-child{color:var(--dsw-alias-marshal-accent)}
@container mv-direct (max-width:1000px){
  .mv-direct-head{padding:10px 12px}
  .mv-direct-drawer{position:absolute;inset-block:0;inset-inline-end:0;max-width:100%;z-index:4;background:var(--dsw-alias-marshal-surface);box-shadow:var(--dsw-alias-marshal-shadow)}
  .mv-direct-drawer .mv-drawer-close{display:flex;align-self:end;flex:none}
}
@container mv-direct (max-width:730px){
  .mv-direct-rail{width:58px;padding:8px 5px}
  .mv-direct-rail button{justify-content:center;padding-inline:4px}
  .mv-direct-rail :is(.mv-rail-title,.mv-copy,small){position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
  .mv-chat-record{flex-wrap:wrap}
  .mv-history-actions{width:100%;justify-content:end}
}
@container mv-direct (max-width:540px){
  .mv-direct-tools{flex-wrap:wrap;gap:2px}
  .mv-direct-tools .mv-btn{font-size:12px;padding-inline:6px}
}

.mv-guidance-dialog{box-sizing:border-box;max-width:min(var(--mv-float-width),calc(100vw - 2 * var(--mv-lg)));max-height:calc(100vh - 2 * var(--mv-xl));overscroll-behavior:contain}
.mv-guidance-dialog::backdrop{background:color-mix(in srgb,currentColor 35%,transparent)}

.mv-picker{position:relative;min-width:0}
.mv-picker-popover{position:absolute;inset-block-end:calc(100% + var(--mv-xs));left:var(--mv-picker-offset,0px);z-index:var(--mv-float-z);box-sizing:border-box;width:min(calc(3 * var(--mv-float-width) / 2),calc(100vw - 2 * var(--mv-lg)));padding:var(--mv-sm);border:1px solid var(--dsw-alias-marshal-border);border-radius:var(--mv-radius);background:var(--dsw-alias-marshal-surface);box-shadow:var(--dsw-alias-marshal-shadow)}
.mv-picker-chips{display:flex;flex-wrap:wrap;gap:var(--mv-xs)}
.mv-picker-chips:not(:empty){margin-block-start:var(--mv-xs)}
.mv-picker-chip{max-width:100%;border-radius:var(--mv-pill);overflow-wrap:anywhere}
.mv-cascade3-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--mv-sm)}
.mv-cascade3-col{display:flex;flex-direction:column;gap:var(--mv-xs);min-width:0;max-height:min(calc(12 * var(--mv-xl)),45vh);overflow:auto;overscroll-behavior:contain;padding:var(--mv-xs);overflow-wrap:anywhere}
.mv-cascade3-col+.mv-cascade3-col{border-inline-start:1px solid var(--dsw-alias-marshal-border)}
.mv-cascade3-col input{max-width:100%}
.mv-cascade3-label{position:sticky;top:0;background:var(--dsw-alias-marshal-surface);padding-block:var(--mv-xs)}
.mv-cascade3-choice,.mv-dag-node{box-sizing:border-box;display:grid;gap:var(--mv-xs);min-width:0;min-height:var(--mv-control);padding:var(--mv-xs) var(--mv-sm);border:1px solid transparent;border-radius:var(--mv-radius);background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer;overflow-wrap:anywhere}
.mv-cascade3-choice:hover:not(:disabled),.mv-dag-node:hover{background:var(--dsw-alias-marshal-hover)}
.mv-cascade3-choice[aria-pressed="true"],.mv-dag-actions [aria-pressed="true"]{background:var(--dsw-alias-marshal-tint);border-color:var(--dsw-alias-marshal-accent)}
.mv-cascade3-choice:disabled{cursor:default}
.mv-cascade3-choice small{color:var(--dsw-alias-marshal-muted);font-size:var(--mv-font-small);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}

.mv-dag-sidebar{position:relative;display:flex;flex-direction:column;flex:none;box-sizing:border-box;max-width:100%;min-height:0;border-inline-start:1px solid var(--dsw-alias-marshal-border);background:var(--dsw-alias-marshal-surface)}
.mv-dag-sidebar[data-collapsed="true"]{width:calc(var(--mv-control) + 2 * var(--mv-sm))}
.mv-dag-resize{position:absolute;inset-block:0;inset-inline-start:0;width:var(--mv-xs);cursor:col-resize;touch-action:none;z-index:1}
.mv-dag-resize:hover,.mv-dag-resize:active{background:var(--dsw-alias-marshal-accent)}
.mv-dag-header,.mv-dag-actions{display:flex;align-items:center;gap:var(--mv-sm);padding:var(--mv-sm);min-width:0}
.mv-dag-header{justify-content:space-between;border-block-end:1px solid var(--dsw-alias-marshal-border)}
.mv-dag-header strong{overflow-wrap:anywhere}
.mv-dag-actions{flex-wrap:wrap;padding-inline:0}
.mv-dag-content:not([hidden]){display:flex;flex-direction:column;min-height:0;overflow:auto;padding-inline:var(--mv-md)}
.mv-dag-body{padding-block:var(--mv-sm)}
.mv-dag-layer{display:grid}
.mv-dag-node{margin-inline:var(--mv-xs);border-color:var(--dsw-alias-marshal-border);background:var(--dsw-alias-marshal-layer);font-variant-numeric:tabular-nums}
.mv-dag-state{display:flex;align-items:center;gap:var(--mv-xs);color:var(--dsw-alias-marshal-muted)}
.mv-dag-state svg{flex:none}
.mv-dag-state[data-state="done"]{color:var(--dsw-alias-marshal-success)}
.mv-dag-state[data-state="running"]{color:var(--dsw-alias-marshal-accent)}
.mv-dag-state:is([data-state="failed"],[data-state="interrupted"],[data-state="review-blocked"],[data-state="permission-blocked"]){color:var(--dsw-alias-marshal-danger)}
.mv-dag-edges{display:block;width:100%;height:var(--mv-xl);color:var(--dsw-alias-marshal-muted);pointer-events:none}
.mv-dag-resize:focus-visible,.mv-dag-node:focus-visible,.mv-cascade3-choice:focus-visible{outline:2px solid var(--dsw-alias-marshal-accent);outline-offset:-2px}
.mv-dag-dialog{box-sizing:border-box;width:min(calc(2 * var(--mv-float-width)),calc(100vw - 2 * var(--mv-lg)));max-height:calc(100dvh - 2 * var(--mv-xl));padding:0;border:1px solid var(--dsw-alias-marshal-border);border-radius:var(--mv-radius);background:var(--dsw-alias-marshal-surface);box-shadow:var(--dsw-alias-marshal-shadow);overscroll-behavior:contain}
.mv-dag-dialog::backdrop{background:color-mix(in srgb,currentColor 35%,transparent)}
.mv-dag-dialog>.mv-dag-header{position:sticky;top:0;background:var(--dsw-alias-marshal-surface)}
.mv-dag-dialog-body{padding:var(--mv-md);overflow-wrap:anywhere}
.mv-dag-detail h3{font-size:var(--mv-font-title);margin-block:var(--mv-md) var(--mv-xs)}
.mv-dag-detail p,.mv-dag-detail ol,.mv-dag-detail ul{margin-block:var(--mv-xs)}
.mv-dag-log,.mv-dag-diff{max-height:calc(12 * var(--mv-xl));overflow:auto;padding:var(--mv-sm);border-radius:var(--mv-radius);background:var(--dsw-alias-marshal-layer);font-size:var(--mv-font-small);tab-size:4}
.mv-dag-log{white-space:pre-wrap;overflow-wrap:anywhere}
.mv-dag-diff [data-change="add"]{color:var(--dsw-alias-marshal-success)}
.mv-dag-diff [data-change="remove"]{color:var(--dsw-alias-marshal-danger)}
/* Match the host's color-scheme while keeping text legible over the office. */
.mv-agents-top,.mv-agents-tabs,.mv-office{
  --ink:light-dark(var(--mv-light-text),var(--mv-dark-text));--quiet:light-dark(var(--mv-light-muted),var(--mv-dark-muted));
  --paper:light-dark(#f2f4f8,#101216);--card:light-dark(#fff,#1c1f25);
  --soft:light-dark(#ecf0f5,#2a2e36);--line:light-dark(#2035501c,#e2edff20);
  --blue:var(--dsw-alias-marshal-accent);--selection:light-dark(#e6f0ff,#1c3350);
  --segment:light-dark(#fff,#474c56);--shadow:0 1px 3px #0b1c3814,0 0 0 1px var(--line);
  color:var(--ink);font:14px/1.45 -apple-system,BlinkMacSystemFont,system-ui,"PingFang SC","Microsoft YaHei",sans-serif;
  font-variant-numeric:tabular-nums;
}
.mv-agents-top{gap:6px;font-size:13px}
.mv-agents-top h2{font-size:18px;font-weight:650;min-width:max-content}
.mv-agents-top .mv-btn,.mv-agents-tabs .mv-btn{border:0;border-radius:9px;min-height:32px;justify-content:center;font-weight:500}
.mv-agents-top .mv-btn:is(:first-of-type,[aria-expanded=true]){color:var(--blue);background:var(--selection)}
.mv-agents-tabs{align-self:start;background:var(--soft);padding:3px;border-radius:12px;gap:2px;max-width:100%;box-sizing:border-box}
.mv-agents-tabs .mv-btn{font-size:13px;padding-inline:14px;color:var(--quiet)}
.mv-agents-tabs .mv-btn[aria-pressed=true],.mv-office .office-controls button[aria-pressed=true]{
  color:var(--ink);background:var(--segment);font-weight:600;box-shadow:var(--shadow)
}

.mv-office{container-type:inline-size;min-width:0;flex:1;--badge:light-dark(#ffffffed,#1c2029ed)}
.mv-office-grid{display:grid;grid-template-columns:minmax(0,1fr) clamp(302px,33%,390px);gap:14px}
.mv-office :is(button,textarea){color:inherit;font:inherit;border:0;background:none;box-sizing:border-box}
.mv-office button{cursor:pointer}
.mv-office button:disabled{cursor:default;color:var(--quiet)}
.mv-office :is(button,textarea):focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.mv-office .office-stage,.mv-office-directory{border-radius:20px;background:var(--card);box-shadow:var(--shadow);height:clamp(480px,calc(100dvh - 215px),930px);overflow:hidden}
.mv-office .office-stage{position:relative;display:grid;place-items:center;isolation:isolate;touch-action:pan-y;user-select:none;background:var(--paper)}
.mv-office .office-stage p{max-width:24em;padding:20px;text-align:center;color:var(--quiet)}
.mv-office canvas{position:absolute;inset:0;width:100%;height:100%;cursor:grab}
.mv-office canvas:active{cursor:grabbing}
.mv-office .office-controls,.mv-office-focus,.mv-office-directory header,.mv-office .office-person{display:flex;align-items:center;gap:11px}
.mv-office .office-controls,.mv-office .mv-office-focus{
  position:absolute;z-index:200;border-radius:32px;backdrop-filter:blur(18px) saturate(140%);
  box-shadow:0 3px 16px #1323421a,0 0 0 1px var(--line),inset 0 1px #ffffff2b
}
.mv-office .office-controls{top:14px;right:14px;gap:2px;padding:4px;background:light-dark(#e8edf4d9,#15191fde)}
.mv-office .office-controls button{font-size:13px;font-weight:550;min-height:34px;min-width:56px;padding:4px 14px;border-radius:24px}
.mv-office .office-controls button:hover:not([aria-pressed=true]){background:var(--line)}
.mv-office .office-pin{
  position:absolute;inset:0 auto auto 0;width:68px;height:clamp(50px,var(--office-unit,50px),100px);padding:0;font-size:12px;
  touch-action:none;-webkit-touch-callout:none;will-change:transform
}
.mv-office .office-pin[data-phase=lift]{cursor:grabbing}
.mv-office .office-pin:not(.visiting){max-width:var(--hit-size,none);max-height:var(--hit-size,none)}
.mv-office .office-pin:not(.visiting)::before{
  content:"";position:absolute;left:50%;top:50%;pointer-events:none;height:1px;
  background:color-mix(in srgb,var(--ink) 48%,transparent);box-shadow:0 0 2px var(--card);
  width:max(0px,hypot(var(--pointer-x),var(--pointer-y)) - 16px);transform-origin:left center;
  transform:rotate(atan2(calc(-1 * var(--pointer-y)),calc(-1 * var(--pointer-x)))) translateX(16px)
}
.mv-office .office-pin>span{
  position:absolute;top:auto;bottom:calc(50% + 12px);left:50%;transform:translateX(-50%);
  display:grid;grid-template-columns:minmax(0,1fr);text-align:center;white-space:nowrap;
  width:max-content;min-width:4.5em;max-width:100px;box-sizing:border-box;
  padding:4px 8px;border-radius:11px;line-height:1.2;background:var(--badge);
  box-shadow:0 1px 2px #0a19291c,0 2px 8px #0a19290f,0 0 0 1px var(--line)
}
.mv-office .office-pin b{overflow:hidden;text-overflow:ellipsis;font-weight:600}
.mv-office .office-pin small{font-size:max(11px,.87em);font-weight:500;color:color-mix(in srgb,var(--ink) 33%,var(--quiet))}
.mv-office .office-pin:is(:hover,:focus-visible,[aria-pressed=true],[data-phase=lift])>span{background:var(--card);box-shadow:0 0 0 2px var(--blue),0 3px 8px #13234229}
.mv-office .office-pin.visiting{height:max(120px,var(--office-unit,0px));width:max(99px,calc(var(--office-unit,0px) * .8))}
.mv-office .office-pin.visiting>span{bottom:calc(50% + clamp(44px,6cqw,100px));max-width:min(230px,80cqw);font-size:14px;padding:6px 14px}
.mv-office .mv-office-focus{bottom:16px;max-width:calc(100% - 32px);padding:5px 16px 5px 5px;background:var(--badge)}
.mv-office-focus strong{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:15px}
.mv-office-state{font-size:13px;color:var(--quiet);white-space:nowrap;flex:none;font-weight:500}
.mv-office [data-mode=work]{--dot:var(--blue)}
.mv-office [data-mode=wait]{--dot:light-dark(#b66404,#ffc46d)}
.mv-office [data-mode=away]{--dot:light-dark(#757e8c,#a2acb9)}
.mv-office [data-mode=work]:is(.mv-office-state,b){color:var(--blue)}
.mv-office-state[data-mode=wait]{color:light-dark(#914900,#ffc46d)}
.mv-office-state::before,.mv-office .office-pin b::before{
  content:"";display:inline-block;width:6px;height:6px;margin-right:5px;vertical-align:.17em;border-radius:50%;
  background:var(--dot,light-dark(#198653,#5bd499))
}

.mv-office-directory{display:flex;flex-direction:column;min-width:0}
.mv-office-directory header{flex:none;flex-wrap:wrap;gap:8px;padding:17px 18px;border-bottom:1px solid var(--line);color:var(--quiet);font-size:13px}
.mv-office-directory header b{margin-left:auto;font-weight:550}
.mv-office-directory header strong,.mv-office-details strong{font-size:17px;font-weight:650;color:var(--ink)}
.mv-office-people{min-height:84px;flex:1;overflow:auto;overscroll-behavior:contain;padding:6px;scroll-padding:6px}
.mv-office .office-person{position:relative;width:100%;padding:10px 12px;text-align:left;border-radius:13px}
.mv-office .office-person+.office-person::before{content:"";position:absolute;top:0;left:65px;right:12px;height:1px;background:var(--line)}
.mv-office .office-person:hover{background:var(--paper)}
.mv-office .office-person[aria-pressed=true]{background:var(--selection)}
.mv-office .office-person:is(:hover,[aria-pressed=true])::before,.mv-office .office-person:is(:hover,[aria-pressed=true])+.office-person::before{visibility:hidden}
.mv-office-name strong{overflow-wrap:anywhere;text-wrap:balance}
.mv-office-name{flex:1;min-width:0;overflow-wrap:anywhere}
.mv-office .office-person strong{font-size:15px;font-weight:600}
.mv-office-directory small{display:block;color:var(--quiet);font-size:13px;line-height:1.46}
.mv-office-name small{margin-top:2px}
.mv-office-face{flex:none;display:grid;place-items:center;background:var(--soft) center/cover;width:42px;aspect-ratio:1;color:var(--quiet);border-radius:50%;overflow:hidden}
.mv-office-details{display:grid;flex:0 1 auto;grid-template-columns:minmax(0,1fr);gap:10px;padding:16px 18px;overflow-wrap:anywhere;border-bottom:1px solid var(--line);min-height:180px;overflow:auto}
.mv-office-details p{margin:0;line-height:1.55;max-height:6.2em;overflow:auto}
.mv-office-details .mv-line{gap:11px}
.mv-office-details .mv-line button{flex:none;display:grid;place-items:center;color:var(--quiet);width:32px;height:32px;border-radius:50%;background:var(--soft)}
.mv-office-details textarea{width:100%;min-height:82px;padding:10px 12px;background:var(--paper);border:1px solid var(--line);border-radius:12px;resize:vertical}
.mv-office-details textarea::placeholder{color:var(--quiet);opacity:1}
.mv-office-details .mv-office-actions button{flex:1 0 auto;min-height:36px;min-width:52px;padding:7px 10px;background:var(--soft);color:var(--blue);border-radius:10px;font-size:13px;font-weight:600}
.mv-office-details .mv-office-actions button.mv-office-send{background:var(--blue);color:light-dark(#fff,#081a32)}
.mv-office-details .mv-office-actions button:disabled{background:var(--paper);color:var(--quiet);font-weight:500}
.mv-office-details button:hover:not(:disabled){filter:brightness(.94)}
@media(prefers-reduced-motion:no-preference){
  .mv-office :is(.office-person,.office-controls button){transition:background-color .16s,color .16s,box-shadow .16s}
}
@container(min-width:1280px){
  .mv-office .office-pin{font-size:14px}
  .mv-office .office-pin>span{max-width:132px}
  .mv-office .office-pin.visiting>span{font-size:16px;max-width:248px}
}
@container(max-width:760px){
  .mv-office-grid{grid-template-columns:100%;gap:14px}
  .mv-office .office-stage{height:clamp(370px,114cqw,636px)}
  .mv-office-directory{height:auto}
  .mv-office-people{flex:none;overflow:visible}
  .mv-office .office-pin{width:56px;height:44px}
  .mv-office .office-pin>span{max-width:clamp(6em,22cqw,100px);padding:3px 6px;line-height:1.15}
}
@media(prefers-reduced-transparency:reduce),(prefers-contrast:more){
  .mv-office{--badge:var(--card)}
  .mv-office .office-controls,.mv-office .mv-office-focus{background:var(--soft);backdrop-filter:none}
}
@media(pointer:coarse){
  .mv-office .office-controls button,.mv-office-details .mv-office-actions button{min-height:44px}
  .mv-office-details .mv-line button{width:44px;height:44px}
}
`;

    const marshalVnextStyleRefs = new WeakMap();
    function ensureMarshalVnextStyles() {
      if (typeof document === 'undefined' || !document.head) return () => {};
      let style = document.getElementById('marshal-vnext-styles');
      if (!style) {
        style = document.createElement('style');
        style.id = 'marshal-vnext-styles';
        style.textContent = marshalVnextCss;
        document.head.appendChild(style);
        marshalVnextStyleRefs.set(style, 0);
      }
      if (!marshalVnextStyleRefs.has(style)) return () => {};
      marshalVnextStyleRefs.set(style, marshalVnextStyleRefs.get(style) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const refs = marshalVnextStyleRefs.get(style) - 1;
        if (refs) marshalVnextStyleRefs.set(style, refs);
        else { marshalVnextStyleRefs.delete(style); style.remove(); }
      };
    }
