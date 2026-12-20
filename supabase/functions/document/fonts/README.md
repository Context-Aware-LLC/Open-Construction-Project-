# Fonts in printed documents

Noto Sans, Noto Serif and Noto Sans Mono, regular and bold, under the
[SIL Open Font License](OFL.txt). They are kept as text so they travel with the
function wherever it runs, with nothing to download.

Each holds Latin (with Vietnamese), Greek, Cyrillic and currency signs. A
character outside that prints as `?`. To change the set, take the hinted TTFs
from [notofonts.github.io](https://github.com/notofonts/notofonts.github.io)
and run, for each file:

```sh
python -m fontTools.subset NotoSans-Regular.ttf --layout-features='' --no-hinting \
  --drop-tables+=GSUB,GPOS,GDEF --name-IDs='0,1,2,3,4,5,6,13,14' \
  --unicodes='U+0020-007E,U+00A0-024F,U+02BC,U+02C6,U+02C7,U+02D8-02DD,U+0386-03CE,U+0400-045F,U+0490-0491,U+1E80-1E85,U+1E9E,U+1EA0-1EF9,U+2010-2015,U+2018-201E,U+2020-2022,U+2026,U+2030,U+2032,U+2033,U+2039,U+203A,U+2044,U+20A0-20BF,U+2116,U+2122,U+2190-2193,U+2212,U+2215,U+2248,U+2260,U+2264,U+2265,U+25A1'
```

Then write the regular and bold files into `sans.ts`, `serif.ts` or `mono.ts`
as base64.
