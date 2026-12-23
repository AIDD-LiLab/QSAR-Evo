# User guide sources

`USER-GUIDE.template.md` is the single source of the user guide. The product name appears in it only as the `{{APP}}` placeholder (the version and date are filled in too), so renaming the software is one command:

```powershell
python docs/user-guide/build-guide.py --name "New Name" --out User-Guide
```

It writes `USER-GUIDE.md` (with `images/`), `User-Guide.docx` and `User-Guide.pdf` into the output folder. It needs `python-docx`, `markdown` and `Pillow`; the PDF is printed by headless Chrome (set `CHROME` if Chrome is not in its usual place).

`images/` holds the 24 screenshots, taken from the packaged application with the product icon and name removed from the page before each capture and a demonstration project that has no Chinese text. After a rename, only these things in the guide depend on the name and need a check: the text produced from `{{APP}}`, the launcher and executable file names in section 3, and the application data folder `%APPDATA%\<name>\harness`. Retake the screenshots only if the interface itself changes.

The guide describes behaviour that is also documented, with source links, in [RUNTIME-MECHANISMS.md](../RUNTIME-MECHANISMS.md), [MODEL-CONNECTIONS.md](../MODEL-CONNECTIONS.md), [PROJECTS.md](../PROJECTS.md) and [KNOWLEDGE-LIBRARY.md](../KNOWLEDGE-LIBRARY.md).
