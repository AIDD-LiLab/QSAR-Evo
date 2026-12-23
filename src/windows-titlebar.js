export const WINDOWS_TITLEBAR_HEIGHT = 32

export const WINDOWS_TITLEBAR_CSS = `
  html {
    background-color: Canvas;
  }

  html::before {
    content: "";
    position: fixed;
    z-index: 2147483646;
    top: 0;
    left: 0;
    width: 100%;
    height: env(titlebar-area-height, ${WINDOWS_TITLEBAR_HEIGHT}px);
    box-sizing: border-box;
    background-color: #f1f5f3;
    border-bottom: 1px solid #dce5e1;
    pointer-events: none;
  }

  html::after {
    content: "QSAR-Evo";
    position: fixed;
    z-index: 2147483647;
    top: 0;
    left: env(titlebar-area-x, 0px);
    width: env(titlebar-area-width, 100%);
    height: env(titlebar-area-height, ${WINDOWS_TITLEBAR_HEIGHT}px);
    box-sizing: border-box;
    padding-inline: 14px;
    color: #3e5351;
    font-family: "Segoe UI", system-ui, sans-serif;
    font-size: 12px;
    font-weight: 600;
    line-height: env(titlebar-area-height, ${WINDOWS_TITLEBAR_HEIGHT}px);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    user-select: none;
    -webkit-app-region: drag;
    app-region: drag;
  }

  @media (prefers-color-scheme: dark) {
    html::before {
      background-color: #1c2525;
      border-bottom-color: #33403e;
    }

    html::after {
      color: #e7efed;
    }
  }

  .skip-link:focus {
    top: calc(env(titlebar-area-height, ${WINDOWS_TITLEBAR_HEIGHT}px) + 8px);
  }

  body {
    box-sizing: border-box !important;
    height: 100vh !important;
    padding-top: env(titlebar-area-height, ${WINDOWS_TITLEBAR_HEIGHT}px) !important;
    background-color: var(--dsw-alias-bg-base, Canvas) !important;
    overflow: hidden !important;
  }
`

export async function applyWindowsTitleBarStyle(webContents) {
  await webContents.insertCSS(WINDOWS_TITLEBAR_CSS)
}
