# 第三方组件与许可声明

SodaGlow 自身以 **AGPL-3.0-only** 发布（见 [LICENSE](LICENSE)）。
`installer/payload/soda-amll.js`（以及安装包中同名的 `soda-amll.js`）是一个打包产物，
里面包含了下面这些第三方代码，它们各自仍适用自己的许可证。

## 打包进插件产物的组件

| 组件 | 版本 | 许可证 | 版权 |
| --- | --- | --- | --- |
| [@applemusic-like-lyrics/core](https://github.com/amll-dev/applemusic-like-lyrics) | 0.6.0 | AGPL-3.0-only | AMLL 项目贡献者 |
| [gl-matrix](https://github.com/toji/gl-matrix) | 4.0.0-beta.2 | MIT | Copyright 2024 Brandon Jones, Colin MacKenzie IV |
| [@ungap/structured-clone](https://github.com/ungap/structured-clone) | 1.4.0 | ISC | Copyright (c) 2021, Andrea Giammarchi, @WebReflection |
| [bezier-easing](https://github.com/gre/bezier-easing) | 3.1.0 | MIT | Copyright (c) 2014 Gaëtan Renaudeau |

说明：

- **AMLL core** 是歌词渲染与流体背景的核心，也是本项目必须以 AGPL-3.0-only 发布的原因：
  AGPL 要求把 AGPL 代码编进可分发的产物时，整体以同一许可证提供。AMLL 的完整许可证文本
  就是本仓库的 [LICENSE](LICENSE)（GNU AGPL v3.0）。
- 其余三个是宽松许可证，要求保留版权与许可声明。它们已经通过构建时的 banner
  写进产物头部，并在本文件中给出全文。

## 安装器内嵌的字体

`installer/assets/SodaGlow-Serif.ttf` 是 [Noto Serif SC](https://fonts.google.com/noto/specimen/Noto+Serif+SC)
**Regular** 的子集（只保留了安装器界面标题用到的字符），以 **SIL Open Font License 1.1**
授权，原字体版权：(c) 2017-2024 Adobe (http://www.adobe.com/)，Copyright 2012 Google Inc.。
完整许可文本见 [installer/assets/OFL.txt](installer/assets/OFL.txt)。
OFL 允许修改与再分发，前提是随附这份版权声明与许可证原文、且不以字体本身单独售卖。

## 仅用于构建、不随产物分发的工具

| 工具 | 版本 | 许可证 |
| --- | --- | --- |
| [esbuild](https://esbuild.github.io/) | 0.28.2 | MIT |

---

## MIT（gl-matrix）

```
Copyright 2024 Brandon Jones, Colin MacKenzie IV

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## ISC（@ungap/structured-clone）

```
ISC License

Copyright (c) 2021, Andrea Giammarchi, @WebReflection

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE
OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

## MIT（bezier-easing）

```
Copyright (c) 2014 Gaëtan Renaudeau

Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated documentation
files (the "Software"), to deal in the Software without
restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.
```
