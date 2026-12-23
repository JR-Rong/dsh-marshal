    const marshalVnextCss = `
.mv-scope,.mv-entry {
  --mv-light-surface:#fff; --mv-dark-surface:#252529;
  --mv-light-layer:#f2f4f7; --mv-dark-layer:#232327;
  --mv-light-text:#0f1115; --mv-dark-text:#f5f6f8;
  --mv-light-muted:#585e66; --mv-dark-muted:#c4c8ce;
  --mv-light-accent:#1f6feb; --mv-dark-accent:#84b4ff;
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
.mv-memory-detail{flex:none;display:flex;flex-direction:column;gap:var(--mv-sm);width:min(320px,100%);box-sizing:border-box;overflow:auto;padding:var(--mv-md);border:1px solid var(--dsw-alias-marshal-border);border-radius:var(--mv-radius);background:var(--dsw-alias-marshal-surface);box-shadow:var(--dsw-alias-marshal-shadow)}
.mv-memory-head{display:grid;gap:calc(var(--mv-xs) + 2px);padding-block-end:var(--mv-sm);border-block-end:1px solid var(--dsw-alias-marshal-border)}
.mv-memory-title{margin:0;font-size:calc(var(--mv-font-title) + 2px);line-height:1.35;overflow-wrap:anywhere}
.mv-memory-meta{font-size:var(--mv-font-small);color:var(--dsw-alias-marshal-muted);font-variant-numeric:tabular-nums}
.mv-memory-cue{padding:var(--mv-xs) var(--mv-sm);border-radius:var(--mv-sm);font-size:var(--mv-font-small);color:var(--dsw-alias-marshal-muted);background:var(--dsw-alias-marshal-layer);border-inline-start:2px solid var(--dsw-alias-marshal-accent);overflow-wrap:anywhere}
.mv-memory-body{margin:0;white-space:pre-wrap;font-size:var(--mv-font);line-height:1.7;overflow-wrap:anywhere}
.mv-memory-conflict{display:grid;gap:var(--mv-sm);padding:var(--mv-sm);border-radius:var(--mv-radius);background:color-mix(in srgb,#d08a2a 12%,var(--dsw-alias-marshal-surface));border:1px solid color-mix(in srgb,#d08a2a 38%,transparent)}
.mv-memory-conflict p{margin:0;font-size:var(--mv-font-small)}
.mv-memory-list{flex:none;display:flex;flex-direction:column;width:min(268px,34%);min-height:0;box-sizing:border-box;overflow:hidden;border:1px solid var(--dsw-alias-marshal-border);border-radius:var(--mv-radius);background:var(--dsw-alias-marshal-surface)}
.mv-memory-list-head{display:flex;align-items:center;justify-content:space-between;gap:var(--mv-xs);padding:var(--mv-sm) var(--mv-md);border-block-end:1px solid var(--dsw-alias-marshal-border);font-size:var(--mv-font-small);color:var(--dsw-alias-marshal-muted);font-variant-numeric:tabular-nums}
.mv-memory-list-body{flex:1;min-height:0;overflow:auto;padding:var(--mv-xs);display:flex;flex-direction:column;gap:2px}
.mv-memory-row{display:grid;gap:3px;width:100%;box-sizing:border-box;text-align:left;font:inherit;color:inherit;cursor:pointer;padding:7px var(--mv-sm);border-radius:calc(var(--mv-radius) - 4px);border:1px solid transparent;background:transparent;transition:background .12s,border-color .12s}
.mv-memory-row:hover{background:var(--dsw-alias-marshal-hover)}
.mv-memory-row[data-active="true"]{background:var(--dsw-alias-marshal-tint);border-color:color-mix(in srgb,var(--dsw-alias-marshal-accent) 45%,transparent)}
.mv-memory-row-title{font-size:var(--mv-font-small);font-weight:var(--mv-weight);line-height:1.38;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.mv-memory-row-meta{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-marshal-muted);font-variant-numeric:tabular-nums}
.mv-memory-canvas-shell{flex:1;min-width:0;min-height:0;position:relative;border-radius:14px;overflow:hidden;border:1px solid var(--dsw-alias-marshal-border)}
.mv-memory-hud{position:absolute;inset-block-start:10px;inset-inline:10px;display:flex;align-items:center;justify-content:space-between;gap:var(--mv-sm);flex-wrap:wrap;pointer-events:none;z-index:2}
.mv-memory-hud-bar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;pointer-events:auto;padding:4px 6px;border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-marshal-surface) 88%,transparent);backdrop-filter:blur(8px);border:1px solid var(--dsw-alias-marshal-border);box-shadow:0 2px 8px #0001}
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
.mv-office{container-type:inline-size;min-width:0;flex:1;--paper:light-dark(#f4f2e8,#191e23);--card:light-dark(#fffef9,#252b30);--leaf:light-dark(#13784b,#8be1b0);--quiet:light-dark(#697066,#b4bcb8);--line:light-dark(#353b2e1a,#d7e8d820);color:light-dark(#252b25,#f4f5f0)}
.mv-office-grid{display:grid;grid-template-columns:minmax(0,1fr) clamp(262px,32%,370px);gap:16px;background:var(--paper);padding:14px;border-radius:22px;box-sizing:border-box}
.mv-office :is(button,textarea){color:inherit;font:inherit;border:0;background:none;box-sizing:border-box}
.mv-office button{cursor:pointer}
.mv-office button:disabled{opacity:.5;cursor:default}
.mv-office button:focus-visible{outline:2px solid var(--leaf);outline-offset:-2px}
.mv-office .office-stage,.mv-office-directory{border-radius:16px;background:var(--card);box-shadow:0 0 0 1px var(--line);height:clamp(470px,calc(100dvh - 215px),930px);overflow:hidden}
.mv-office .office-stage{position:relative;display:grid;place-items:center;isolation:isolate;touch-action:pan-y;user-select:none}
.mv-office canvas{position:absolute;inset:0;width:100%;height:100%;cursor:grab}
.mv-office .office-controls,.mv-office-focus,.mv-office-directory header,.mv-office .office-person{display:flex;align-items:center;gap:10px}
.mv-office .office-controls{position:absolute;z-index:200;top:14px;right:14px;gap:6px}
.mv-office .office-controls button,.mv-office .mv-office-focus{background:var(--card);box-shadow:0 2px 8px #30281518;padding:8px 16px;border-radius:28px;font-weight:600}
.mv-office .office-controls button[aria-pressed=true],.mv-office .mv-office-send{background:#178453;color:#fff}
.mv-office .office-pin{position:absolute;inset:0 auto auto 0;width:78px;height:58px;padding:0;font-size:12px;will-change:transform}
.mv-office .office-pin span{position:absolute;left:50%;top:-12px;transform:translateX(-50%);background:var(--card);max-width:95px;padding:3px 9px;border-radius:24px;font-weight:600;box-shadow:0 1px 4px #201f1524;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.mv-office .office-pin:hover span{color:var(--leaf);box-shadow:0 0 0 2px var(--leaf)}
.mv-office .office-pin.visiting{height:120px;width:99px}
.mv-office .office-pin.visiting span{max-width:240px;font-size:14px;padding:6px 14px}
.mv-office .mv-office-focus{position:absolute;bottom:14px;z-index:200;padding:4px 16px 4px 4px}
.mv-office-state{font-size:12px;color:var(--leaf);white-space:nowrap}
.mv-office-state::before,.mv-office .office-pin span::before{content:"";display:inline-block;background:#69bd8e;vertical-align:2px;width:6px;height:6px;margin-right:5px;border-radius:100%}
.mv-office [data-mode=work]::before,.mv-office .office-pin[data-mode=work] span::before{background:#099459}
.mv-office [data-mode=away]::before,.mv-office .office-pin[data-mode=away] span::before{background:#939896}
.mv-office [data-mode=wait]::before,.mv-office .office-pin[data-mode=wait] span::before{background:#ef952c}
.mv-office-directory{display:flex;flex-direction:column;overflow:auto}
.mv-office-directory header{padding:16px 14px;color:var(--quiet);font-size:12px}
.mv-office-directory header b{margin-left:auto;color:var(--leaf)}
.mv-office-directory header strong,.mv-office-details strong{font-size:16px;color:var(--dsw-alias-marshal-text);overflow-wrap:anywhere}
.mv-office-people{min-height:92px;flex:auto;overflow:auto;overscroll-behavior:contain}
.mv-office .office-person{width:100%;padding:11px 14px;border-top:1px solid var(--line);text-align:left}
.mv-office .office-person:hover,.mv-office .office-person[aria-pressed=true],.mv-office-details{background:color-mix(in srgb,var(--leaf) 8%,transparent)}
.mv-office-name{flex:1;min-width:0;overflow-wrap:anywhere}
.mv-office-directory small{display:block;color:var(--quiet);font-size:12px}
.mv-office-face{flex:none;display:grid;place-items:center;background:#f4eddf center/cover;width:41px;aspect-ratio:1;color:#755826;border-radius:50%;overflow:hidden}
.mv-office-details{display:grid;padding:14px;gap:8px;overflow-wrap:anywhere;border-top:1px solid var(--line);min-height:180px;overflow:auto}
.mv-office-details p{margin:0}
.mv-office-details .mv-line button{font-size:20px;margin-left:auto}
.mv-office-details textarea{width:100%;padding:10px 12px;background:var(--card);border:1px solid var(--line);border-radius:10px;resize:vertical}
.mv-office-details .mv-actions button{flex:auto;background:var(--card);border-radius:22px;padding:7px 10px}
.mv-office-details .mv-actions button.mv-office-send{background:#178453;color:white}
@container(max-width:760px){
 .mv-office-grid{grid-template-columns:100%;padding:10px;gap:12px}
 .mv-office .office-stage{height:clamp(370px,114cqw,636px)}
 .mv-office-directory{height:auto;overflow:visible}
 .mv-office-people{overflow:visible}
 .mv-office .office-pin{width:56px;height:44px;font-size:10px}
 .mv-office .office-pin span{top:-8px;max-width:18cqw;padding:2px 6px}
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
