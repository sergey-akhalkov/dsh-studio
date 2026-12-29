export const CLIENT_CSS = `
.ra-ws{display:flex;flex-direction:column;min-height:0;height:100%;color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.4 var(--dsw-font-sans,system-ui,sans-serif)}
.ra-ws-collapsed{align-items:center;padding:8px 4px;gap:8px}
.ra-ws-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px 4px;gap:6px}
.ra-ws-title{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary,#8f96a6)}
.ra-ws-actions{display:flex;gap:2px}
.ra-icon-btn{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#a9afbd);font:inherit;cursor:pointer}
.ra-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#fff)}
.ra-search{margin:2px 10px 8px;box-sizing:border-box;width:calc(100% - 20px);background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:6px;color:inherit;font:inherit;padding:5px 8px;outline:none}
.ra-search:focus{border-color:var(--dsw-alias-border-focus,#4d7cff)}
.ra-ws-scroll{flex:1;min-height:0;overflow:auto;padding:0 6px 12px}
.ra-section{margin-top:6px}
.ra-section-head{display:flex;align-items:center;justify-content:space-between;padding:4px 4px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:10px;font-weight:600;letter-spacing:.06em;text-transform:uppercase}
.ra-pc,.ra-local-ws{margin:1px 0}
.ra-pc-head,.ra-folder-row{display:flex;align-items:center;gap:4px;width:100%;box-sizing:border-box;border:0;background:transparent;color:inherit;font:inherit;text-align:left;border-radius:6px;padding:4px 4px;cursor:pointer}
.ra-pc-head:hover,.ra-folder-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
.ra-pc-name{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ra-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex:none}
.ra-dot.online{background:var(--dsw-alias-state-business-primary,#35c777);box-shadow:0 0 0 2px rgba(53,199,119,.16)}
.ra-dot.offline{background:var(--dsw-alias-label-dimmed,#6b7280)}
.ra-dot.checking,.ra-dot.attention{background:var(--dsw-alias-state-warn-primary,#c9a227)}
.ra-rg-root{display:block}
.ra-rg{display:flex;flex-direction:column;color:var(--dsw-alias-label-primary,#e7e9ee);font-family:inherit}
.ra-rg button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;text-align:left}
.ra-rg button:focus-visible{outline:2px solid var(--dsw-alias-border-focus,#4d7cff);outline-offset:-2px}
.ra-rg-pc{display:flex;flex-direction:column}
.ra-rg-pc-head{width:100%;height:32px;box-sizing:border-box;display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;background-clip:padding-box;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border-radius:var(--dsw-radius-md,8px)}
.ra-rg-pc-head:hover{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
.ra-rg-chev{color:var(--dsw-alias-label-tertiary,#8f96a6);flex:none;transition:transform .15s var(--ds-ease-in-out,ease);width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center}
.ra-rg-pc-head[aria-expanded=false]>.ra-rg-chev{transform:rotate(-90deg)}
.ra-rg-pc-icon{color:var(--dsw-alias-label-tertiary,#8f96a6);flex:none}
.ra-rg-pc-head.offline .ra-rg-pc-icon{color:var(--dsw-alias-label-caption,#6f7782)}
.ra-rg-pc-name{font-size:14px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ra-rg-pc-head.offline .ra-rg-pc-name{color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-rg-role{flex:none;padding:2px 4px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));border-radius:4px;color:var(--dsw-alias-label-tertiary,#9ba5b3);font:700 8px/1 ui-monospace,Consolas,monospace;letter-spacing:.045em;text-transform:uppercase}
.ra-rg-pc-status{margin-left:auto;flex:none;display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-state-business-primary,#4ed17e);font-size:10px;line-height:16px;font-weight:600;white-space:nowrap}
.ra-rg-pc-head.offline .ra-rg-pc-status{color:var(--dsw-alias-label-tertiary,#7e858f)}
.ra-rg-dot{display:inline-block;width:6px;height:6px;border-radius:50%;flex:none}
.ra-rg-dot.online{background:var(--dsw-alias-state-business-primary,#4ed17e)}
.ra-rg-dot.offline{background:var(--dsw-alias-label-dimmed,#6f7782)}
.ra-rg-dot.attention{background:var(--dsw-alias-state-warn-primary,#f5a623)}
.ra-rg-workspace{display:flex;flex-direction:column}
.ra-rg-ws-row{width:100%;height:32px;box-sizing:border-box;display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;background-clip:padding-box;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border-radius:var(--dsw-radius-md,8px);color:var(--dsw-alias-label-primary,#e7e9ee);font-size:14px;line-height:20px}
.ra-rg-ws-row:hover{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
.ra-rg-slot{flex:none;width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary,#8f96a6)}
.ra-rg-folder.active{color:var(--dsw-alias-state-business-primary,#4d7cff)}
.ra-rg-ws-row .ra-rg-chev{display:none}
@media (hover:hover){.ra-rg-ws-row:hover .ra-rg-folder{display:none}.ra-rg-ws-row:hover .ra-rg-chev{display:inline-flex}}
.ra-rg-arrow{transition:transform 150ms var(--ds-ease-in-out,ease)}
.ra-rg-arrow.open{transform:rotate(90deg)}
.ra-rg-ws-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ra-rg-pc.offline .ra-rg-ws-row{color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-rg-pc.offline .ra-rg-slot{color:var(--dsw-alias-label-caption,#6f7782)}
.ra-rg-sess-row{width:100%;height:32px;box-sizing:border-box;display:flex;align-items:center;gap:0;border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;background-clip:padding-box;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border-radius:var(--dsw-radius-md,8px);color:var(--dsw-alias-label-primary,#e7e9ee);font-size:14px;line-height:20px}
.ra-rg-sess-row:hover,.ra-rg-sess-row.selected{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
.ra-rg-sess-title{flex:1;min-width:0;margin:0 12px 0 var(--dsh-sidebar-label-gap,6px);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ra-rg-sess-time{flex:none;font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-inline-end:-1px}
.ra-rg-sess-row.offline .ra-rg-sess-title{color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-rg-sess-row.offline .ra-rg-sess-time{color:var(--dsw-alias-label-caption,#6f7782)}
.ra-rg-empty{padding:2px 8px 6px calc(var(--dsh-sidebar-row-padding,12px) + 24px);color:var(--dsw-alias-label-tertiary,#7e8794);font-size:12px;line-height:18px}
.ra-badge{font-size:9px;line-height:1;padding:2px 4px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover,rgba(77,124,255,.16));color:var(--dsw-alias-link,#a9c1ff);text-transform:uppercase;letter-spacing:.04em}
.ra-folder-row{padding-left:14px;color:var(--dsw-alias-label-secondary,#b6bdca);font-size:12px}
.ra-folder-icon{opacity:.65;font-size:11px}
.ra-folder-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ra-session-row{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 6px 4px 26px;border-radius:6px;cursor:pointer}
.ra-session-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
.ra-session-row.selected{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#fff)}
.ra-session-row.local{padding:0 4px 0 0;gap:2px}
.ra-session-open{display:flex;align-items:center;gap:6px;flex:1;min-width:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 6px 4px 26px;border-radius:6px;cursor:pointer}
.ra-session-open:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
.ra-session-row.offline{opacity:.62}
.ra-session-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.ra-session-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}
.ra-session-meta{font-size:10px;color:var(--dsw-alias-label-tertiary,#8f96a6);display:flex;gap:6px;align-items:center}
.ra-pill{font-size:9px;border-radius:4px;padding:1px 4px;white-space:nowrap}
.ra-pill.attention{background:rgba(245,166,35,.16);color:var(--dsw-alias-state-warn-label,#f5b454)}
.ra-pill.running{background:rgba(53,199,119,.14);color:var(--dsw-alias-state-business-primary,#7fe0a8)}
.ra-pill.done{background:rgba(255,255,255,.06);color:var(--dsw-alias-label-tertiary,#8f96a6)}
.ra-pill.offline{background:rgba(255,255,255,.04);color:var(--dsw-alias-label-dimmed,#7f8797)}
.ra-pill.checking{background:rgba(201,162,39,.14);color:var(--dsw-alias-state-warn-label,#c9a227)}
.ra-row-actions{display:inline-flex;gap:1px;opacity:0}
.ra-session-row:hover .ra-row-actions,.ra-session-row:focus-within .ra-row-actions{opacity:1}
.ra-folder-row:hover .ra-row-actions,.ra-folder-row:focus-within .ra-row-actions{opacity:1}
.ra-row-actions .ra-icon-btn{min-width:20px;height:20px;font-size:11px}
.ra-empty{padding:5px 12px;color:var(--dsw-alias-label-tertiary,#7f8797);font-size:11px}
.ra-error{padding:5px 12px;color:var(--dsw-alias-state-error-primary,#f0a8a8);font-size:11px}
.ra-remote-panel{display:flex;height:100%;min-height:0;background:var(--dsw-alias-bg-layer-1,#17181b);color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.5 var(--dsw-font-sans,system-ui,sans-serif)}
.ra-remote-panel:focus{outline:none}
.ra-remote-main{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.ra-remote-head{display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#2b2e36);min-height:44px;box-sizing:border-box}
.ra-remote-head-title{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ra-remote-head-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8f96a6);display:flex;gap:6px;align-items:center}
.ra-banner{padding:7px 16px;font-size:12px;background:var(--dsw-alias-state-warn-tertiary,rgba(245,166,35,.10));color:var(--dsw-alias-state-warn-label,#e8c27e);border-bottom:1px solid var(--dsw-alias-state-warn-secondary,rgba(245,166,35,.18))}
.ra-banner.error{background:rgba(240,100,100,.1);color:var(--dsw-alias-state-error-primary,#f0a8a8)}
.ra-remote-body{display:flex;flex:1;min-height:0;min-width:0}
.ra-thread-wrap{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.ra-thread{flex:1;min-height:0;overflow:auto;padding:16px 22px;display:flex;flex-direction:column;gap:12px}
.ra-thread-more{display:flex;justify-content:center}
.ra-msg{max-width:min(720px,92%);border-radius:10px;padding:8px 11px;white-space:pre-wrap;word-break:break-word}
.ra-msg.user{align-self:flex-end;background:rgba(77,124,255,.16);border:1px solid rgba(77,124,255,.22)}
.ra-msg.assistant{align-self:flex-start;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#2e323c)}
.ra-msg-role{font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-bottom:3px}
.ra-event{align-self:flex-start;font:11px/1.4 ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-tertiary,#8f96a6);padding:3px 2px;max-width:100%;overflow-wrap:anywhere}
.ra-event summary{cursor:pointer}
.ra-event pre{margin:4px 0 0;white-space:pre-wrap;max-height:240px;overflow:auto;color:var(--dsw-alias-label-secondary,#b6bdca)}
.ra-composer{border-top:1px solid var(--dsw-alias-border-l2,#2b2e36);padding:10px 16px 12px;display:flex;gap:8px;align-items:flex-end}
.ra-textarea{flex:1;min-height:38px;max-height:180px;resize:vertical;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:8px;color:inherit;font:inherit;padding:8px 10px;outline:none}
.ra-textarea:focus{border-color:var(--dsw-alias-border-focus,#4d7cff)}
.ra-textarea:disabled{opacity:.5}
.ra-btn{border:1px solid var(--dsw-alias-border-l2,#343844);background:var(--dsw-alias-bg-layer-2,#22242a);color:inherit;border-radius:7px;padding:6px 10px;font:inherit;cursor:pointer}
.ra-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.ra-btn:disabled{opacity:.45;cursor:default}
.ra-primary{background:var(--dsw-alias-button-primary-fill,#3d6df2);border-color:var(--dsw-alias-button-primary-fill,#3d6df2);color:var(--dsw-alias-label-primary-foreground,light-dark(#fff,#222))}
.ra-primary:hover{background:var(--dsw-alias-button-primary-hover,#4d7cff);border-color:var(--dsw-alias-button-primary-hover,#4d7cff)}
.ra-danger{color:var(--dsw-alias-state-error-primary,#f0a8a8);border-color:rgba(240,100,100,.3)}
.ra-panel-side{width:280px;flex:none;border-left:1px solid var(--dsw-alias-border-l2,#2b2e36);overflow:auto;padding:10px 0;display:flex;flex-direction:column}
.ra-panel-section{margin:0 0 10px}
.ra-panel-head{display:flex;align-items:center;gap:6px;width:100%;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:5px 12px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-panel-count{margin-left:auto;color:var(--dsw-alias-label-tertiary,#8f96a6);font-weight:400}
.ra-panel-row{display:flex;flex-direction:column;gap:1px;width:100%;box-sizing:border-box;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 12px;cursor:pointer}
.ra-panel-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
.ra-panel-row-title{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ra-panel-row-sub{font-size:10px;color:var(--dsw-alias-label-tertiary,#8f96a6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ra-panel-value{padding:4px 12px;font-size:11px;color:var(--dsw-alias-label-secondary,#b6bdca);word-break:break-word}
.ra-card{margin:0 12px 8px;padding:9px 10px;border:1px solid rgba(245,166,35,.24);border-radius:8px;background:rgba(245,166,35,.06)}
.ra-card.q{border-color:rgba(77,124,255,.25);background:rgba(77,124,255,.06)}
.ra-card-title{font-weight:600;font-size:12px;margin-bottom:2px}
.ra-card-desc{font-size:11px;color:var(--dsw-alias-label-secondary,#b6bdca);margin-bottom:7px;overflow-wrap:anywhere}
.ra-card-actions{display:flex;gap:6px;flex-wrap:wrap}
.ra-card-note{font-size:10px;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-top:6px;overflow-wrap:anywhere}
.ra-settings{max-width:860px;padding:20px 26px 36px;color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.5 var(--dsw-font-sans,system-ui,sans-serif)}
.ra-settings input[type=text],.ra-settings input[type=password],.ra-settings select,.ra-settings textarea{background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:6px;color:inherit;font:inherit;padding:5px 7px}
.ra-settings textarea{width:100%;min-height:90px;box-sizing:border-box;font:11px/1.4 ui-monospace,Consolas,monospace}
.ra-settings code{font:11px/1.4 ui-monospace,Consolas,monospace;color:var(--dsw-alias-link,#b6c6ea)}
.ra-settings-notice{padding:7px 9px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);font-size:12px;margin:8px 0;overflow-wrap:anywhere}
.ra-settings-notice.error{border-color:rgba(240,100,100,.35);color:var(--dsw-alias-state-error-primary,#f0a8a8)}
.ra-settings-notice.ok{border-color:var(--dsw-alias-state-success-tertiary,rgba(53,199,119,.3));color:var(--dsw-alias-state-success-primary,#8fe0ae)}
.ra-muted{color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px}
.ra-set .ra-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:32px;padding:0 13px;border-radius:8px;font-size:12.5px;font-weight:550;white-space:nowrap}
.ra-set .ra-btn-small{min-height:28px;padding:0 10px;font-size:11.5px}
.ra-set .ra-btn-ghost{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-set .ra-btn-ghost:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-set .ra-btn-danger-ghost{background:transparent;border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f08f8f) 28%,transparent);color:var(--dsw-alias-state-error-primary,#f08f8f)}
.ra-set .ra-btn-danger-ghost:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f08f8f) 10%,transparent)}
.ra-set-hero{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;flex-wrap:wrap;margin-bottom:6px}
.ra-set-hero h2{margin:0 0 6px;font-size:22px;line-height:1.2;font-weight:650;letter-spacing:-.015em}
.ra-set-lead{margin:0;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:13px;max-width:56ch}
.ra-status-pill{display:inline-flex;align-items:center;gap:7px;min-height:28px;padding:0 10px;border-radius:14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 25%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 10%,transparent);color:var(--dsw-alias-state-success-primary,#69d193);font-size:11.5px;font-weight:550;white-space:nowrap;flex:none}
.ra-status-pill.is-down{border-color:var(--dsw-alias-border-l2,#30333c);background:var(--dsw-alias-bg-layer-2,#202227);color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-status-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}
.ra-tabs{display:flex;gap:22px;margin-top:22px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));overflow-x:auto;scrollbar-width:none}
.ra-tabs::-webkit-scrollbar{display:none}
.ra-tab{position:relative;border:0;background:transparent;padding:9px 0 11px;color:var(--dsw-alias-label-tertiary,#8f96a6);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;flex:none}
.ra-tab:hover{color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-tab.active{color:var(--dsw-alias-label-primary,#e7e9ee);font-weight:600}
.ra-tab.active::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--dsw-alias-state-business-primary,#4d7cff);border-radius:2px 2px 0 0}
.ra-set-panel{padding-top:22px}
.ra-tab-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:14px}
.ra-tab-head h3{margin:0 0 4px;font-size:15px;font-weight:620;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-tab-head p{margin:0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:12px;max-width:60ch;line-height:1.45}
.ra-setup-card{display:flex;align-items:center;justify-content:space-between;gap:26px;padding:22px 24px;border-radius:14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 30%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 8%,var(--dsw-alias-bg-layer-2,#202227))}
.ra-setup-card.done{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 28%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 8%,var(--dsw-alias-bg-layer-2,#202227))}
.ra-setup-card.ra-option{display:block;min-width:0}
.ra-setup-copy{min-width:0;max-width:480px}
.ra-setup-copy h3{margin:0 0 5px;font-size:18px;font-weight:650;letter-spacing:-.01em;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-setup-copy p{margin:0 0 13px;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:12.5px;max-width:50ch;line-height:1.45}
.ra-setup-copy .ra-micro{margin:10px 0 0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px}
.ra-setup-eyebrow{color:var(--dsw-alias-state-business-primary,#5c8df6);font-size:11.5px;font-weight:600;margin-bottom:4px}
.ra-setup-card.done .ra-setup-eyebrow{color:var(--dsw-alias-state-success-primary,#69d193)}
.ra-setup-art{flex:none;width:168px}
.ra-setup-art svg{width:100%;height:auto;display:block}
.ra-ill-fill{fill:var(--dsw-alias-bg-layer-1,#18191c)}
.ra-ill-accent{stroke:var(--dsw-alias-state-business-primary,#4d7cff)}
.ra-ill-line{stroke:var(--dsw-alias-label-tertiary,#8f96a6)}
.ra-ill-soft{fill:var(--dsw-alias-bg-layer-3,#2a2d36)}
.ra-checklist{list-style:none;padding:0;margin:0 0 16px;display:grid;gap:7px}
.ra-checklist-item{display:flex;align-items:flex-start;gap:8px;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:12.5px}
.ra-checklist-item.done{color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-checklist-item.todo{color:var(--dsw-alias-label-primary,#e7e9ee);font-weight:550}
.ra-check-mark{flex:none;width:16px;height:16px;margin-top:1px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 15%,transparent);color:var(--dsw-alias-state-success-primary,#69d193);font-size:10px;line-height:1}
.ra-checklist-item.done .ra-check-mark{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 15%,transparent);color:var(--dsw-alias-state-success-primary,#69d193)}
.ra-checklist-item.todo .ra-check-mark{border:1.5px solid var(--dsw-alias-state-business-primary,#4d7cff);background:transparent}
.ra-overview-stack{margin-top:16px;display:grid;gap:12px}
.ra-set-card{border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:12px;padding:16px 18px;background:var(--dsw-alias-bg-layer-2,#202227);min-width:0}
.ra-set-card h3{margin:0 0 3px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-set-card h4{margin:16px 0 6px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-set-card + .ra-set-card{margin-top:12px}
.ra-setting-row{display:flex;align-items:center;justify-content:space-between;gap:22px}
.ra-setting-title{font-size:12.5px;font-weight:550;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-setting-desc{margin-top:2px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;max-width:56ch;line-height:1.45}
.ra-switch{position:relative;width:36px;height:20px;flex:none;padding:0;border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#18191c);cursor:pointer;transition:background .16s ease,border-color .16s ease}
.ra-switch>span{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-secondary,#a9afbd);transition:transform .16s ease,background .16s ease}
.ra-switch[aria-checked="true"]{background:var(--dsw-alias-button-primary-fill,#3d6df2);border-color:var(--dsw-alias-button-primary-fill,#3d6df2)}
.ra-switch[aria-checked="true"]>span{transform:translateX(16px);background:var(--dsw-alias-label-primary-foreground,#fff)}
.ra-switch:disabled{opacity:.45;cursor:default}
.ra-card-line{display:flex;align-items:center;justify-content:space-between;gap:16px}
.ra-card-line h3{margin:0 0 3px;font-size:13px;font-weight:600}
.ra-card-line p{margin:0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;line-height:1.45;max-width:60ch}
.ra-link-btn{border:0;background:transparent;padding:0;color:var(--dsw-alias-link,#7aaaff);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap}
.ra-link-btn:hover:not(:disabled){text-decoration:underline}
.ra-link-btn:disabled{opacity:.45;cursor:default}
.ra-link-btn.ra-link-danger{color:var(--dsw-alias-state-error-primary,#f08f8f)}
.ra-onboarding-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;align-items:start;margin-top:18px}
.ra-field{display:grid;gap:6px;margin:0 0 12px}
.ra-field>span{font-size:11.5px;color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-set .ra-field input,.ra-set .ra-field select{height:32px;min-height:32px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#30333c);background:var(--dsw-alias-bg-layer-1,#18191c);color:var(--dsw-alias-label-primary,#e7e9ee);font:inherit;font-size:12.5px;box-sizing:border-box;width:100%}
.ra-micro{margin:0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px;line-height:1.45}
.ra-request-list{display:grid;gap:10px;margin-bottom:14px}
.ra-request-card{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:12px 14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6b566) 32%,transparent);border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6b566) 8%,transparent)}
.ra-request-main{min-width:0}
.ra-request-title{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-request-sub{color:var(--dsw-alias-label-secondary,#a9afbd);font-size:11.5px;margin-top:2px}
.ra-request-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.ra-pc-list{min-width:0}
.ra-pc-row{display:flex;align-items:center;gap:12px;padding:12px 2px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));flex-wrap:wrap}
.ra-pc-list>.ra-pc-row:first-child{border-top:0}
.ra-pc-block{border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.ra-pc-block .ra-pc-row{border-top:0}
.ra-glyph{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:var(--dsw-alias-bg-layer-1,#18191c);color:var(--dsw-alias-label-secondary,#a9afbd);flex:none}
.ra-pc-main{flex:1;min-width:0}
.ra-pc-name{display:flex;align-items:center;flex-wrap:wrap;gap:7px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee);overflow-wrap:anywhere}
.ra-pc-sub{margin-top:2px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.ra-chip{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:5px;font-size:10.5px;font-weight:600;line-height:1}
.ra-chip-local{color:var(--dsw-alias-label-secondary,#a9afbd);background:var(--dsw-alias-bg-layer-1,#18191c);font-weight:500}
.ra-chip-primary{color:var(--dsw-alias-state-business-primary,#6b97f7);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#6b97f7) 14%,transparent)}
.ra-pc-status{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;white-space:nowrap}
.ra-pc-status.online{color:var(--dsw-alias-state-success-primary,#69d193)}
.ra-pc-status .ra-status-dot{background:currentColor}
.ra-pc-actions{display:flex;align-items:center;gap:12px;flex:none;flex-wrap:wrap}
.ra-role-editor{margin:0 0 12px 44px;padding:12px 14px;border-radius:10px;background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c)}
.ra-role-editor>p{margin:0 0 8px;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:11.5px}
.ra-choice-list{display:grid;gap:7px}
.ra-choice{display:flex;align-items:flex-start;gap:9px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#202227);cursor:pointer}
.ra-choice:has(input:checked){border-color:var(--dsw-alias-state-business-primary,#4d7cff);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary,#4d7cff)}
.ra-choice input{margin:3px 0 0;accent-color:var(--dsw-alias-state-business-primary,#4d7cff)}
.ra-choice b{display:block;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-choice small{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px;margin-top:1px;line-height:1.4}
.ra-role-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:10px;flex-wrap:wrap}
.ra-empty-card{display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap;padding:16px 18px;border:1px dashed var(--dsw-alias-border-l2,#30333c);border-radius:12px;background:var(--dsw-alias-bg-layer-2,#202227);margin-top:12px}
.ra-empty-card b{display:block;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-empty-card span{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:12px;margin-top:2px}
.ra-key-list{padding:2px 16px}
.ra-key-row{display:flex;align-items:center;gap:11px;padding:11px 0;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));flex-wrap:wrap}
.ra-key-row:last-child{border-bottom:0}
.ra-add-key{margin-top:12px;display:grid;gap:4px}
.ra-info-note{display:flex;gap:9px;align-items:flex-start;margin-top:14px;padding:10px 12px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6b566) 7%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6b566) 20%,transparent);color:var(--dsw-alias-label-secondary,#a9afbd);font-size:11.5px;line-height:1.45}
.ra-info-note svg{flex:none;margin-top:1px;color:var(--dsw-alias-state-warn-primary,#e6b566)}
.ra-kv{margin:10px 0 0;display:grid;gap:8px}
.ra-kv>div{display:flex;gap:14px;align-items:baseline;flex-wrap:wrap}
.ra-kv dt{flex:none;width:170px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px}
.ra-kv dd{margin:0;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:11.5px;overflow-wrap:anywhere}
.ra-ok-text{color:var(--dsw-alias-state-success-primary,#69d193);margin-left:6px}
.ra-tech-actions{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-top:14px}
.ra-code-area{margin-top:10px;min-height:90px;box-sizing:border-box;font:11px/1.4 ui-monospace,Consolas,monospace}
.ra-manual-row{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:9px 0;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));margin-top:10px}
.ra-manual-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ra-danger-zone{margin-top:14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#f08f8f) 22%,transparent);border-radius:10px;padding:12px 14px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f08f8f) 4%,transparent)}
.ra-danger-title{color:var(--dsw-alias-state-error-primary,#f08f8f);font-size:11.5px;font-weight:600;margin-bottom:5px}
.ra-danger-row{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:8px 0;flex-wrap:wrap}
.ra-danger-row+.ra-danger-row{border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.ra-danger-row b{display:block;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-danger-row span{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;margin-top:1px}
.ra-wizard{padding-top:4px}
.ra-wizard-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:18px}
.ra-wizard-head h2{margin:0 0 4px;font-size:20px;font-weight:650;letter-spacing:-.012em;outline:none}
.ra-wizard-head p{margin:0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:12px;max-width:60ch;line-height:1.45}
.ra-wizard-grid{display:grid;grid-template-columns:204px minmax(0,1fr);gap:30px;align-items:start}
.ra-wsteps{list-style:none;padding:0;margin:0;display:grid}
.ra-wstep{position:relative;display:flex;align-items:flex-start;gap:10px;padding:0 0 22px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:12px}
.ra-wstep:last-child{padding-bottom:0}
.ra-wstep::before{content:"";position:absolute;left:10px;top:22px;bottom:2px;width:1px;background:var(--dsw-alias-border-l2,#30333c)}
.ra-wstep:last-child::before{display:none}
.ra-wnum{width:21px;height:21px;border-radius:50%;flex:none;display:grid;place-items:center;border:1px solid var(--dsw-alias-border-l2,#30333c);background:var(--dsw-alias-bg-layer-2,#202227);color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums}
.ra-wstep.active{color:var(--dsw-alias-label-primary,#e7e9ee);font-weight:600}
.ra-wstep.active .ra-wnum{background:var(--dsw-alias-button-primary-fill,#3d6df2);border-color:var(--dsw-alias-button-primary-fill,#3d6df2);color:var(--dsw-alias-label-primary-foreground,#fff)}
.ra-wstep.done{color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-wstep.done .ra-wnum{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 15%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 30%,transparent);color:var(--dsw-alias-state-success-primary,#69d193)}
.ra-wstep b{display:block;line-height:21px;font-weight:inherit}
.ra-wstep small{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px;margin-top:2px;font-weight:400}
.ra-wpanel h3{margin:0 0 6px;font-size:17px;font-weight:650;letter-spacing:-.005em;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-wpanel>p{margin:0 0 13px;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:12.5px;max-width:56ch;line-height:1.45}
.ra-wactions{display:flex;justify-content:flex-end;align-items:center;flex-wrap:wrap;gap:8px;margin-top:20px}
.ra-wactions .left{margin-right:auto}
.ra-path-hint{display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;margin:2px 0 14px;padding:8px 11px;border-radius:9px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);font-size:12px;color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-path-hint b{color:var(--dsw-alias-label-primary,#e7e9ee);font-weight:600}
.ra-pair-art{display:flex;align-items:center;justify-content:center;gap:16px;padding:18px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);margin-bottom:16px}
.ra-pair-pc{width:128px;padding:12px 10px;border-radius:10px;background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c);text-align:center;color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-pair-pc svg{margin:0 auto 7px;color:var(--dsw-alias-label-secondary,#a9afbd)}
.ra-pair-pc b{display:block;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-pair-pc span{display:block;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-top:1px}
.ra-pair-arrow{color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:17px}
.ra-code-card{display:flex;justify-content:center;gap:16px;padding:20px 16px;margin:6px 0 10px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 9%,var(--dsw-alias-bg-layer-2,#202227));border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 30%,transparent);border-radius:12px}
.ra-code-card span{font:650 34px/1 ui-monospace,Consolas,monospace;letter-spacing:.08em;color:var(--dsw-alias-label-primary,#e7e9ee);padding:4px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-1,#18191c)}
.ra-waiting{display:flex;align-items:center;gap:9px;padding:12px 14px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,#30333c);background:var(--dsw-alias-bg-layer-2,#202227);color:var(--dsw-alias-label-secondary,#a9afbd);font-size:12.5px}
.ra-spinner{width:14px;height:14px;border-radius:50%;border:2px solid color-mix(in srgb,var(--dsw-alias-label-tertiary,#8f96a6) 35%,transparent);border-top-color:var(--dsw-alias-state-business-primary,#4d7cff);animation:ra-spin .8s linear infinite;flex:none}
@keyframes ra-spin{to{transform:rotate(360deg)}}
.ra-verify-box{display:flex;align-items:center;gap:11px;padding:12px 13px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c)}
.ra-verify-box .ra-glyph{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 14%,transparent);color:var(--dsw-alias-state-business-primary,#6b97f7)}
.ra-verify-box b{display:block;font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
.ra-verify-box small{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px;margin-top:1px}
.ra-success-mark{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 14%,transparent);color:var(--dsw-alias-state-success-primary,#69d193);border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 28%,transparent);margin-bottom:14px}
.ra-join-targets{display:grid;gap:8px;margin-top:6px}
.ra-join-target{display:flex;align-items:center;gap:11px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#202227)}
@media (max-width:720px){
  .ra-wizard-grid{grid-template-columns:1fr;gap:18px}
  .ra-wsteps{grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
  .ra-wstep{padding-bottom:0;flex-direction:column;gap:5px;font-size:11px}
  .ra-wstep::before{display:none}
  .ra-wstep small{display:none}
  .ra-role-editor{margin-left:0}
  .ra-setup-art{display:none}
}
@media (prefers-reduced-motion:reduce){
  .ra-spinner{animation:none}
  .ra-switch,.ra-switch>span{transition:none}
}
.ra-ws button:focus-visible,.ra-ws input:focus-visible,.ra-menu button:focus-visible,.ra-remote-panel button:focus-visible,.ra-remote-panel textarea:focus-visible,.ra-remote-panel a:focus-visible,.ra-remote-panel summary:focus-visible,.ra-settings button:focus-visible,.ra-settings input:focus-visible,.ra-settings select:focus-visible,.ra-settings textarea:focus-visible{outline:2px solid var(--dsw-alias-border-focus,#4d7cff);outline-offset:1px}
.ra-menu{position:fixed;z-index:1000;min-width:180px;padding:4px;border:1px solid var(--dsw-alias-border-l2,#333640);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#202227);box-shadow:0 8px 24px rgba(0,0,0,.35);display:flex;flex-direction:column}
.ra-menu button{border:0;background:transparent;color:inherit;text-align:left;padding:6px 10px;border-radius:5px;font:inherit;cursor:pointer}
.ra-menu button:hover,.ra-menu button:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.ra-rename-form{display:flex;gap:2px;align-items:center;flex:1;min-width:0}
.ra-rename-input{flex:1;min-width:0;background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-focus,#4d7cff);border-radius:5px;color:inherit;font:inherit;padding:2px 5px}
.ra-local-ws[draggable=true],.ra-session-row.local[draggable=true]{cursor:grab}
`
