# Zotero MCP — optional third-party software, not bundled

QSAR-Evo can, **only when the user explicitly asks for it** (Settings → Tools & extensions → *Install Zotero MCP*),
download and install the third-party project **Zotero MCP** (PyPI package `zotero-mcp-server`) into a private virtual
environment under the application's data folder, so that the research assistant can search the user's Zotero library.

**It is not part of QSAR-Evo's source tree, installers or packages.** No source code or binary of Zotero MCP is
included in this distribution; the user's own computer downloads it from PyPI after the user has read and accepted the
information shown in the install dialog.

| | |
|---|---|
| Project | https://github.com/54yyyu/zotero-mcp |
| Package | `zotero-mcp-server` on https://pypi.org/project/zotero-mcp-server/ |
| Release installed by this build | 0.13.2, wheel `zotero_mcp_server-0.13.2-py3-none-any.whl` (SHA-256 `40e334536dbc30c94b9a4ae60257bbf765ca9238bb635e82094b8456c07004e1`, checked before anything is installed) |
| License | MIT — Copyright (c) 2025 Zotero MCP Contributors — https://github.com/54yyyu/zotero-mcp/blob/main/LICENSE |

The installed copy keeps its own license files (pip places them in the virtual environment's `*.dist-info` folder).
Only the Zotero MCP package itself is hash-pinned. Its dependencies are resolved by pip from PyPI at install time, only as
prebuilt packages (they are not hash-pinned one by one), and carry their own licenses. pip and Python run in isolated mode,
so `PIP_*` variables, a user `pip.ini` and `PYTHONPATH` cannot redirect the download.

Zotero MCP is not affiliated with, endorsed by, or maintained by QSAR-Evo. *Zotero* is a trademark of the
Corporation for Digital Scholarship; QSAR-Evo is not affiliated with Zotero.

If you redistribute QSAR-Evo **together with** a copy of Zotero MCP, you must include Zotero MCP's MIT license text
and copyright notice with that copy.
