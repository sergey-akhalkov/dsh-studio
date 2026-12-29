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
.ra-settings{max-width:820px;padding:18px 22px;color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.5 var(--dsw-font-sans,system-ui,sans-serif)}
.ra-settings h2{font-size:17px;margin:0 0 4px}
.ra-settings h3{font-size:13px;margin:20px 0 8px}
.ra-settings p{color:var(--dsw-alias-label-secondary,#a9afbd);margin:0 0 8px;font-size:12px}
.ra-settings-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:6px 0}
.ra-settings input[type=text],.ra-settings input[type=password],.ra-settings select,.ra-settings textarea{background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:6px;color:inherit;font:inherit;padding:5px 7px}
.ra-settings textarea{width:100%;min-height:90px;box-sizing:border-box;font:11px/1.4 ui-monospace,Consolas,monospace}
.ra-settings code{font:11px/1.4 ui-monospace,Consolas,monospace;color:var(--dsw-alias-link,#b6c6ea)}
.ra-settings-notice{padding:7px 9px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);font-size:12px;margin:8px 0;overflow-wrap:anywhere}
.ra-settings-notice.error{border-color:rgba(240,100,100,.35);color:var(--dsw-alias-state-error-primary,#f0a8a8)}
.ra-settings-notice.ok{border-color:var(--dsw-alias-state-success-tertiary,rgba(53,199,119,.3));color:var(--dsw-alias-state-success-primary,#8fe0ae)}
.ra-pairing-item{padding:7px 9px;border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:7px;margin:5px 0;display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.ra-muted{color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px}
.ra-ws button:focus-visible,.ra-ws input:focus-visible,.ra-menu button:focus-visible,.ra-remote-panel button:focus-visible,.ra-remote-panel textarea:focus-visible,.ra-remote-panel a:focus-visible,.ra-remote-panel summary:focus-visible,.ra-settings button:focus-visible,.ra-settings input:focus-visible,.ra-settings select:focus-visible,.ra-settings textarea:focus-visible{outline:2px solid var(--dsw-alias-border-focus,#4d7cff);outline-offset:1px}
.ra-menu{position:fixed;z-index:1000;min-width:180px;padding:4px;border:1px solid var(--dsw-alias-border-l2,#333640);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#202227);box-shadow:0 8px 24px rgba(0,0,0,.35);display:flex;flex-direction:column}
.ra-menu button{border:0;background:transparent;color:inherit;text-align:left;padding:6px 10px;border-radius:5px;font:inherit;cursor:pointer}
.ra-menu button:hover,.ra-menu button:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.ra-rename-form{display:flex;gap:2px;align-items:center;flex:1;min-width:0}
.ra-rename-input{flex:1;min-width:0;background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-focus,#4d7cff);border-radius:5px;color:inherit;font:inherit;padding:2px 5px}
.ra-local-ws[draggable=true],.ra-session-row.local[draggable=true]{cursor:grab}
`
