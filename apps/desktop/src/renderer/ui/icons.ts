/*!
 * The MIT License (MIT)
 *
 * Copyright (c) 2022 YANDEX LLC
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
// 来源：@gravity-ui/icons 2.24.0 官方 npm 包的 svgs/；保留原始 viewBox。
// 产品语义名保持兼容；HeroUI 控件的五个内置图标仍由 components.tsx 分发。

export const gravityIconVersion = '2.24.0';
export const gravityIconPackageUrl = 'https://www.npmjs.com/package/@gravity-ui/icons/v/2.24.0';

export type IconNode = {
  readonly tag: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children?: readonly IconNode[];
};

export const iconDefinitions = {
  gear: {
    source: 'Gear',
    sourceFile: 'svgs/gear.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M7.199 2H8.8a.2.2 0 0 1 .2.2c0 1.808 1.958 2.939 3.524 2.034a.2.2 0 0 1 .271.073l.802 1.388a.2.2 0 0 1-.073.272c-1.566.904-1.566 3.164 0 4.069a.2.2 0 0 1 .073.271l-.802 1.388a.2.2 0 0 1-.271.073C10.958 10.863 9 11.993 9 13.8a.2.2 0 0 1-.199.2H7.2a.2.2 0 0 1-.2-.2c0-1.808-1.958-2.938-3.524-2.034a.2.2 0 0 1-.272-.073l-.8-1.388a.2.2 0 0 1 .072-.271c1.566-.905 1.566-3.165 0-4.07a.2.2 0 0 1-.073-.27l.801-1.389a.2.2 0 0 1 .272-.072C5.042 5.138 7 4.007 7 2.199c0-.11.089-.199.199-.199M5.5 2.2c0-.94.76-1.7 1.699-1.7H8.8c.94 0 1.7.76 1.7 1.7a.85.85 0 0 0 1.274.735 1.7 1.7 0 0 1 2.32.622l.802 1.388c.469.813.19 1.851-.622 2.32a.85.85 0 0 0 0 1.472 1.7 1.7 0 0 1 .622 2.32l-.802 1.388a1.7 1.7 0 0 1-2.32.622.85.85 0 0 0-1.274.735c0 .939-.76 1.7-1.699 1.7H7.2a1.7 1.7 0 0 1-1.699-1.7.85.85 0 0 0-1.274-.735 1.7 1.7 0 0 1-2.32-.622l-.802-1.388a1.7 1.7 0 0 1 .622-2.32.85.85 0 0 0 0-1.471 1.7 1.7 0 0 1-.622-2.32l.801-1.389a1.7 1.7 0 0 1 2.32-.622A.85.85 0 0 0 5.5 2.2m4 5.8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M11 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'plug-connection': {
    source: 'PlugConnection',
    sourceFile: 'svgs/plug-connection.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M15.53 1.53A.75.75 0 0 0 14.47.47l-1.29 1.29a4.24 4.24 0 0 0-5.423.483l-.58.58a.96.96 0 0 0 0 1.354l4.646 4.646a.96.96 0 0 0 1.354 0l.58-.58a4.24 4.24 0 0 0 .484-5.423zm-8.5 4.94a.75.75 0 0 1 0 1.06L5.78 8.78l1.44 1.44 1.25-1.25a.75.75 0 0 1 1.06 1.06l-1.25 1.25.543.543a.96.96 0 0 1 0 1.354l-.58.58a4.24 4.24 0 0 1-5.423.484l-1.29 1.29A.75.75 0 0 1 .47 14.47l1.29-1.29a4.24 4.24 0 0 1 .483-5.423l.58-.58a.96.96 0 0 1 1.354 0l.543.543 1.25-1.25a.75.75 0 0 1 1.06 0M3.5 8.62l-.197.197a2.743 2.743 0 0 0 3.879 3.879l.197-.197zm9.197-1.439-.197.197L8.621 3.5l.197-.197a2.743 2.743 0 0 1 3.879 3.879',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  wrench: {
    source: 'Wrench',
    sourceFile: 'svgs/wrench.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm8.581 9.298.776.143q.311.059.643.059A3.5 3.5 0 0 0 13.5 6q0-.177-.027-.352l-1.39 1.39a1.58 1.58 0 0 1-1.114.462A2.47 2.47 0 0 1 8.5 5.03c0-.417.166-.817.461-1.112l1.39-1.39A2.4 2.4 0 0 0 10 2.5a3.5 3.5 0 0 0-3.441 4.143l.143.776-3.813 3.813a1.329 1.329 0 0 0 1.879 1.879zm3.817-6.787a.795.795 0 0 0-.411-1.018C11.87 1.432 11.014 1 10 1a5 5 0 0 0-4.916 5.916l-3.256 3.256a2.828 2.828 0 1 0 4 4l3.256-3.256Q9.53 11 10 11a5 5 0 0 0 5-5c0-1.014-.432-1.87-.493-1.987l-.014-.027a.795.795 0 0 0-1.273-.207l-2.198 2.2a.07.07 0 0 1-.053.021.97.97 0 0 1-.969-.97q0-.03.022-.052L12.22 2.78a.8.8 0 0 0 .178-.27',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'robot-companion': {
    source: 'FaceRobotSmile',
    sourceFile: 'svgs/face-robot-smile.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'g',
        attributes: { fill: 'currentColor', clipPath: 'url(#a)' },
        children: [
          {
            tag: 'path',
            attributes: {
              d: 'M9.238 9.451a.75.75 0 1 1 1.024 1.096 3.316 3.316 0 0 1-4.524.004.75.75 0 0 1 1.024-1.097 1.816 1.816 0 0 0 2.476-.003M6.25 5.5a.75.75 0 0 1 .75.75v1a.75.75 0 0 1-1.5 0v-1a.75.75 0 0 1 .75-.75m3.5 0a.75.75 0 0 1 .75.75v1a.75.75 0 0 1-1.5 0v-1a.75.75 0 0 1 .75-.75',
            },
          },
          {
            tag: 'path',
            attributes: {
              fillRule: 'evenodd',
              d: 'M8 0a.75.75 0 0 1 .75.75V2H11a3 3 0 0 1 3 3 2.19 2.19 0 0 1 1.5 2.081V9.42l-.007.176A2.19 2.19 0 0 1 14 11.5a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3A2.19 2.19 0 0 1 .507 9.595L.5 9.419V7.081C.5 6.137 1.104 5.3 2 5a3 3 0 0 1 3-3h2.25V.75A.75.75 0 0 1 8 0M5 3.5A1.5 1.5 0 0 0 3.5 5v1.081l-1.025.342A.69.69 0 0 0 2 7.08v2.34c0 .299.191.564.475.658l1.025.342v1.08A1.5 1.5 0 0 0 5 13h6a1.5 1.5 0 0 0 1.5-1.5v-1.081l1.025-.342A.69.69 0 0 0 14 9.42V7.081a.69.69 0 0 0-.475-.658L12.5 6.08V5A1.5 1.5 0 0 0 11 3.5z',
              clipRule: 'evenodd',
            },
          },
        ],
      },
      {
        tag: 'defs',
        attributes: {},
        children: [
          {
            tag: 'clipPath',
            attributes: { id: 'a' },
            children: [{ tag: 'path', attributes: { fill: 'currentColor', d: 'M0 0h16v16H0z' } }],
          },
        ],
      },
    ],
  },
  history: {
    source: 'ClockArrowRotateLeft',
    sourceFile: 'svgs/clock-arrow-rotate-left.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M1.5 8a6.5 6.5 0 1 1 7.348 6.445.75.75 0 1 1-.194-1.487A5.001 5.001 0 1 0 4.5 11.57v-1.32a.75.75 0 0 1 1.5 0v3a.75.75 0 0 1-.75.75h-3a.75.75 0 0 1 0-1.5h1.06A6.48 6.48 0 0 1 1.5 8M8 4.25a.75.75 0 0 1 .75.75v2.625l1.033.775a.75.75 0 1 1-.9 1.2l-1.333-1a.75.75 0 0 1-.3-.6V5A.75.75 0 0 1 8 4.25',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  graph: {
    source: 'NodesDown',
    sourceFile: 'svgs/nodes-down.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M13.5 11a1.5 1.5 0 1 0-3 0 1.5 1.5 0 0 0 3 0M12 14a3 3 0 1 0-.79-5.895L10.092 6.15a3 3 0 1 0-4.185 0L4.79 8.105A3.003 3.003 0 0 0 1 11a3 3 0 1 0 5.092-2.15L7.21 6.895a3 3 0 0 0 1.58 0L9.908 8.85A3 3 0 0 0 12 14m-6.5-3a1.5 1.5 0 1 0-3 0 1.5 1.5 0 0 0 3 0M8 2.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  edit: {
    source: 'Pencil',
    sourceFile: 'svgs/pencil.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M11.423 1A3.577 3.577 0 0 1 15 4.577c0 .27-.108.53-.3.722l-.528.529-1.971 1.971-5.059 5.059a3 3 0 0 1-1.533.82l-2.638.528a1 1 0 0 1-1.177-1.177l.528-2.638a3 3 0 0 1 .82-1.533l5.059-5.059 2.5-2.5c.191-.191.451-.299.722-.299m-2.31 4.009-4.91 4.91a1.5 1.5 0 0 0-.41.766l-.38 1.903 1.902-.38a1.5 1.5 0 0 0 .767-.41l4.91-4.91a2.08 2.08 0 0 0-1.88-1.88m3.098.658a3.6 3.6 0 0 0-1.878-1.879l1.28-1.28c.995.09 1.788.884 1.878 1.88z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  refresh: {
    source: 'ArrowsRotateRight',
    sourceFile: 'svgs/arrows-rotate-right.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M8 1.5a6.5 6.5 0 0 0-6.445 5.649.75.75 0 1 0 1.488.194A5.001 5.001 0 0 1 11.57 4.5h-1.32a.75.75 0 0 0 0 1.5h3a.75.75 0 0 0 .75-.75v-3a.75.75 0 0 0-1.5 0v1.06A6.48 6.48 0 0 0 8 1.5m-5.25 13a.75.75 0 0 1-.75-.75v-3a.75.75 0 0 1 .75-.75h3a.75.75 0 0 1 0 1.5H4.43a5.001 5.001 0 0 0 8.528-2.843.75.75 0 1 1 1.487.194A6.501 6.501 0 0 1 3.5 12.691v1.059a.75.75 0 0 1-.75.75',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  sidechats: {
    source: 'Comments',
    sourceFile: 'svgs/comments.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M10 9.5h.621l.44.44 1.51 1.51a.174.174 0 0 0 .295-.136l-.112-1.454-.062-.809.642-.495C14.037 8.016 14.5 7.211 14.5 6c0-1.214-.465-2.019-1.17-2.56-.754-.578-1.902-.94-3.33-.94s-2.576.362-3.33.94C5.966 3.98 5.5 4.786 5.5 6s.465 2.019 1.17 2.56c.754.578 1.902.94 3.33.94m.52 2.02.99.99a1.673 1.673 0 0 0 2.851-1.312l-.111-1.453C15.33 8.91 16 7.663 16 6c0-3.333-2.686-5-6-5-2.127 0-3.995.687-5.06 2.06C2.131 3.384 0 5.03 0 8c0 1.663.669 2.911 1.75 3.745l-.111 1.453A1.673 1.673 0 0 0 4.49 14.51L6 13c1.803 0 3.42-.493 4.52-1.48M4.143 4.736Q4.001 5.32 4 6c0 2.905 2.04 4.544 4.759 4.918-.717.366-1.654.582-2.759.582h-.621l-.44.44-1.51 1.51a.174.174 0 0 1-.295-.136l.112-1.454.062-.809-.642-.495C1.963 10.016 1.5 9.211 1.5 8c0-1.214.465-2.019 1.17-2.56.391-.3.887-.541 1.473-.704',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  wand: {
    source: 'MagicWand',
    sourceFile: 'svgs/magic-wand.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm11.1 5.894-.412.903.671.732 1.356 1.48-1.994-.227-.986-.113-.49.864-.987 1.747-.4-1.967-.198-.972-.973-.198-1.966-.4 1.746-.989.864-.489-.112-.986-.227-1.994L8.47 4.641l.732.67.903-.411 1.826-.832zM7.02 1.276l2.465 2.26 3.043-1.387c.842-.384 1.708.483 1.325 1.324l-1.387 3.043 2.259 2.465c.625.682.069 1.774-.85 1.67l-3.323-.38-1.646 2.911c-.456.805-1.666.613-1.85-.293l-.667-3.277-3.277-.666c-.906-.185-1.098-1.395-.293-1.85l2.91-1.647-.378-3.322c-.105-.92.987-1.476 1.669-.85M5.53 11.53a.75.75 0 1 0-1.06-1.06l-3.5 3.5a.75.75 0 1 0 1.06 1.06z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'progress-feed': {
    source: 'Timeline',
    sourceFile: 'svgs/timeline.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M7.25 1.25v13.5a.75.75 0 0 0 1.5 0V1.25a.75.75 0 0 0-1.5 0M2.5 2H6v1.5H2.5a1 1 0 0 0-1 1v1.75a1 1 0 0 0 1 1H6v1.5h-.5a1 1 0 0 0-1 1v1.75a1 1 0 0 0 1 1H6V14h-.5A2.5 2.5 0 0 1 3 11.5V9.75c0-.356.074-.694.208-1H2.5A2.5 2.5 0 0 1 0 6.25V4.5A2.5 2.5 0 0 1 2.5 2m8 5.25H10v1.5h3.5a1 1 0 0 1 1 1v1.75a1 1 0 0 1-1 1H10V14h3.5a2.5 2.5 0 0 0 2.5-2.5V9.75a2.5 2.5 0 0 0-2.5-2.5h-.708c.134-.306.208-.644.208-1V4.5A2.5 2.5 0 0 0 10.5 2H10v1.5h.5a1 1 0 0 1 1 1v1.75a1 1 0 0 1-1 1',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  logout: {
    source: 'ArrowRightFromSquare',
    sourceFile: 'svgs/arrow-right-from-square.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M14.78 7.47a.75.75 0 0 1 0 1.06l-2.5 2.5a.75.75 0 1 1-1.06-1.06l1.22-1.22H4.75a.75.75 0 0 1 0-1.5h7.69l-1.22-1.22a.75.75 0 0 1 1.06-1.06zM9.5 4.25a.75.75 0 0 1-1.5 0V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v8A1.5 1.5 0 0 0 4 13.5h2.5A1.5 1.5 0 0 0 8 12v-.25a.75.75 0 0 1 1.5 0V12a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3h2.5a3 3 0 0 1 3 3z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  chip: {
    source: 'Cpu',
    sourceFile: 'svgs/cpu.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M7 1.25a.75.75 0 0 0-1.5 0V2.5a3 3 0 0 0-3 3H1.25a.75.75 0 0 0 0 1.5H2.5v2H1.25a.75.75 0 0 0 0 1.5H2.5a3 3 0 0 0 3 3v1.25a.75.75 0 0 0 1.5 0V13.5h2v1.25a.75.75 0 0 0 1.5 0V13.5a3 3 0 0 0 3-3h1.25a.75.75 0 0 0 0-1.5H13.5V7h1.25a.75.75 0 0 0 0-1.5H13.5a3 3 0 0 0-3-3V1.25a.75.75 0 0 0-1.5 0V2.5H7zM10.5 4h-5A1.5 1.5 0 0 0 4 5.5v5A1.5 1.5 0 0 0 5.5 12h5a1.5 1.5 0 0 0 1.5-1.5v-5A1.5 1.5 0 0 0 10.5 4m0 2.25a.75.75 0 0 0-.75-.75h-3.5a.75.75 0 0 0-.75.75v3.5a.75.75 0 0 0 .75.75h3.5a.75.75 0 0 0 .75-.75zM7 7h2v2H7z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  chart: {
    source: 'ChartColumn',
    sourceFile: 'svgs/chart-column.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'g',
        attributes: { clipPath: 'url(#a)' },
        children: [
          {
            tag: 'path',
            attributes: {
              fill: 'currentColor',
              fillRule: 'evenodd',
              d: 'M11.5 3.5h2a.5.5 0 0 1 .5.5v8a.5.5 0 0 1-.5.5h-2a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5m-2.5 9a.5.5 0 0 0 .5-.5V7a.5.5 0 0 0-.5-.5H7a.5.5 0 0 0-.5.5v5a.5.5 0 0 0 .5.5zm-4.5 0A.5.5 0 0 0 5 12v-2a.5.5 0 0 0-.5-.5h-2a.5.5 0 0 0-.5.5v2a.5.5 0 0 0 .5.5zm-1 1.5h-1a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2h2q.26 0 .5.063V7a2 2 0 0 1 2-2h2q.26 0 .5.063V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2z',
              clipRule: 'evenodd',
            },
          },
        ],
      },
      {
        tag: 'defs',
        attributes: {},
        children: [
          {
            tag: 'clipPath',
            attributes: { id: 'a' },
            children: [{ tag: 'path', attributes: { fill: 'currentColor', d: 'M0 0h16v16H0z' } }],
          },
        ],
      },
    ],
  },
  folder: {
    source: 'Folder',
    sourceFile: 'svgs/folder.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm6.44 4.06.439.44H12.5A1.5 1.5 0 0 1 14 6v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11V4.5A1.5 1.5 0 0 1 3.5 3h1.257a1.5 1.5 0 0 1 1.061.44zM.5 4.5a3 3 0 0 1 3-3h1.257a3 3 0 0 1 2.122.879L7.5 3h5a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3h-9a3 3 0 0 1-3-3zm4.25 2a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  moon: {
    source: 'Moon',
    sourceFile: 'svgs/moon.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M8 13.5a5.5 5.5 0 0 0 2.263-10.514 5.5 5.5 0 0 1-7.278 7.278A5.5 5.5 0 0 0 8 13.5M1.045 8.795a7.001 7.001 0 1 0 7.75-7.75l-.028-.003A7 7 0 0 0 8 1c-.527 0-.59.842-.185 1.18a4 4 0 0 1 .342.322A4 4 0 1 1 2.18 7.814C1.842 7.41 1 7.474 1 8a7 7 0 0 0 .045.794',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  reply: {
    source: 'ArrowShapeTurnUpLeft',
    sourceFile: 'svgs/arrow-shape-turn-up-left.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M7 9v2.665a.335.335 0 0 1-.55.257L1.73 7.988a.635.635 0 0 1 0-.976l4.72-3.934a.335.335 0 0 1 .55.257V6h1.5c1.584 0 3.182.571 4.241 1.692.9.951 1.549 2.446 1.31 4.723-.65-1.026-1.365-1.837-2.201-2.413C10.802 9.279 9.677 9 8.5 9zm3 1.731c1.162.396 2.165 1.337 3.151 3.106.223.4.64.663 1.098.663.552 0 1.04-.376 1.143-.917C16.598 7.237 12.322 4.5 8.501 4.5V3.335a1.835 1.835 0 0 0-3.01-1.41L.768 5.86a2.135 2.135 0 0 0 0 3.28l4.721 3.935a1.835 1.835 0 0 0 3.01-1.41V10.5c.533 0 1.03.07 1.5.231',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  search: {
    source: 'Magnifier',
    sourceFile: 'svgs/magnifier.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0m-.82 4.74a6 6 0 1 1 1.06-1.06l2.79 2.79a.75.75 0 1 1-1.06 1.06z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  copy: {
    source: 'Copy',
    sourceFile: 'svgs/copy.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M12 2.5H8A1.5 1.5 0 0 0 6.5 4v1H8a3 3 0 0 1 3 3v1.5h1A1.5 1.5 0 0 0 13.5 8V4A1.5 1.5 0 0 0 12 2.5M11 11h1a3 3 0 0 0 3-3V4a3 3 0 0 0-3-3H8a3 3 0 0 0-3 3v1H4a3 3 0 0 0-3 3v4a3 3 0 0 0 3 3h4a3 3 0 0 0 3-3zM4 6.5h4A1.5 1.5 0 0 1 9.5 8v4A1.5 1.5 0 0 1 8 13.5H4A1.5 1.5 0 0 1 2.5 12V8A1.5 1.5 0 0 1 4 6.5',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'zoom-in': {
    source: 'MagnifierPlus',
    sourceFile: 'svgs/magnifier-plus.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M6.75 11a4.25 4.25 0 1 0 0-8.5 4.25 4.25 0 0 0 0 8.5m0 1.5a5.73 5.73 0 0 0 3.501-1.188l2.719 2.718a.75.75 0 1 0 1.06-1.06l-2.718-2.719A5.75 5.75 0 1 0 6.75 12.5m.75-7.75a.75.75 0 0 0-1.5 0V6H4.75a.75.75 0 0 0 0 1.5H6v1.25a.75.75 0 0 0 1.5 0V7.5h1.25a.75.75 0 0 0 0-1.5H7.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  reset: {
    source: 'ArrowRotateLeft',
    sourceFile: 'svgs/arrow-rotate-left.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M8 1.5a6.5 6.5 0 1 1-6.445 7.348.75.75 0 1 1 1.487-.194A5.001 5.001 0 1 0 4.43 4.5h1.32a.75.75 0 0 1 0 1.5h-3A.75.75 0 0 1 2 5.25v-3a.75.75 0 0 1 1.5 0v1.06A6.48 6.48 0 0 1 8 1.5',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  import: {
    source: 'ArrowDownToLine',
    sourceFile: 'svgs/arrow-down-to-line.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M8.53 11.78a.75.75 0 0 1-1.06 0l-2.5-2.5a.75.75 0 0 1 1.06-1.06l1.22 1.22V1.75a.75.75 0 0 1 1.5 0v7.69l1.22-1.22a.75.75 0 1 1 1.06 1.06zM1.75 13.5a.75.75 0 0 0 0 1.5h12.5a.75.75 0 0 0 0-1.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  export: {
    source: 'ArrowUpFromLine',
    sourceFile: 'svgs/arrow-up-from-line.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M7.47 1.22a.75.75 0 0 1 1.06 0l2.5 2.5a.75.75 0 1 1-1.06 1.06L8.75 3.56v7.69a.75.75 0 0 1-1.5 0V3.56L6.03 4.78a.75.75 0 0 1-1.06-1.06zM1.75 13.5a.75.75 0 0 0 0 1.5h12.5a.75.75 0 0 0 0-1.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  trash: {
    source: 'TrashBin',
    sourceFile: 'svgs/trash-bin.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M9 2H7a.5.5 0 0 0-.5.5V3h3v-.5A.5.5 0 0 0 9 2m2 1v-.5a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2V3H2.251a.75.75 0 0 0 0 1.5h.312l.317 7.625A3 3 0 0 0 5.878 15h4.245a3 3 0 0 0 2.997-2.875l.318-7.625h.312a.75.75 0 0 0 0-1.5zm.936 1.5H4.064l.315 7.562A1.5 1.5 0 0 0 5.878 13.5h4.245a1.5 1.5 0 0 0 1.498-1.438zm-6.186 2v5a.75.75 0 0 0 1.5 0v-5a.75.75 0 0 0-1.5 0m3.75-.75a.75.75 0 0 1 .75.75v5a.75.75 0 0 1-1.5 0v-5a.75.75 0 0 1 .75-.75',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  bell: {
    source: 'Bell',
    sourceFile: 'svgs/bell.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm4.665 7.822.62-3.096a2.77 2.77 0 0 1 5.43 0l.62 3.096a4.8 4.8 0 0 0 1.305 2.44l.194.193a.567.567 0 0 1-.273.953l-.821.19a16.6 16.6 0 0 1-7.48 0l-.82-.19a.567.567 0 0 1-.274-.953l.194-.193a4.77 4.77 0 0 0 1.305-2.44m-1.47-.294.619-3.096a4.27 4.27 0 0 1 8.372 0l.62 3.096c.126.634.438 1.216.895 1.673l.194.194a2.066 2.066 0 0 1-.997 3.475l-.821.19q-1.053.24-2.12.358a2 2 0 0 1-3.913 0 18 18 0 0 1-2.12-.359l-.822-.19a2.067 2.067 0 0 1-.997-3.474L2.3 9.2c.457-.457.769-1.04.895-1.673',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'bell-off': {
    source: 'BellSlash',
    sourceFile: 'svgs/bell-slash.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M3.74 4.8 1.97 3.03a.75.75 0 0 1 1.06-1.06l11 11a.75.75 0 1 1-1.06 1.06l-.957-.956q-1.021.231-2.057.344a2 2 0 0 1-3.912 0 18 18 0 0 1-2.12-.359l-.822-.19a2.067 2.067 0 0 1-.997-3.474L2.3 9.2c.457-.457.769-1.04.895-1.673zm6.996 6.997a16.6 16.6 0 0 1-6.476-.2l-.82-.189a.567.567 0 0 1-.274-.953l.194-.193a4.77 4.77 0 0 0 1.305-2.44l.35-1.747zm.599-3.975q.042.21.101.412l3.025 3.024a2.07 2.07 0 0 0-.566-1.863L13.7 9.2a3.27 3.27 0 0 1-.895-1.673l-.62-3.096a4.27 4.27 0 0 0-6.96-2.408L6.292 3.09a2.77 2.77 0 0 1 4.424 1.637z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  chat: {
    source: 'Comment',
    sourceFile: 'svgs/comment.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm4.843 10.944-.194 2.335a.204.204 0 0 0 .339.17l2.21-1.964.589.013L8 11.5c1.695 0 3.087-.44 4.02-1.177.89-.702 1.48-1.76 1.48-3.323s-.59-2.62-1.48-3.323C11.087 2.94 9.695 2.5 8 2.5s-3.087.44-4.02 1.177C3.09 4.38 2.5 5.437 2.5 7c0 1.648.656 2.742 1.648 3.448zm1.141 3.625 1.77-1.572Q7.875 13 8 13c3.866 0 7-2 7-6s-3.134-6-7-6-7 2-7 6c0 2.117.878 3.674 2.277 4.67l-.123 1.484a1.704 1.704 0 0 0 2.83 1.415',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'rail-chat': {
    source: 'Comment',
    sourceFile: 'svgs/comment.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm4.843 10.944-.194 2.335a.204.204 0 0 0 .339.17l2.21-1.964.589.013L8 11.5c1.695 0 3.087-.44 4.02-1.177.89-.702 1.48-1.76 1.48-3.323s-.59-2.62-1.48-3.323C11.087 2.94 9.695 2.5 8 2.5s-3.087.44-4.02 1.177C3.09 4.38 2.5 5.437 2.5 7c0 1.648.656 2.742 1.648 3.448zm1.141 3.625 1.77-1.572Q7.875 13 8 13c3.866 0 7-2 7-6s-3.134-6-7-6-7 2-7 6c0 2.117.878 3.674 2.277 4.67l-.123 1.484a1.704 1.704 0 0 0 2.83 1.415',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  smartphone: {
    source: 'Smartphone',
    sourceFile: 'svgs/smartphone.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M12 3.5v9a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 4 12.5v-9A1.5 1.5 0 0 1 5.5 2h5A1.5 1.5 0 0 1 12 3.5m-1.5-3a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-5a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3zM6.25 11a.75.75 0 0 0 0 1.5h3.5a.75.75 0 0 0 0-1.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  computer: {
    source: 'Display',
    sourceFile: 'svgs/display.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M12 3H4a1.5 1.5 0 0 0-1.5 1.5v4A1.5 1.5 0 0 0 4 10h8a1.5 1.5 0 0 0 1.5-1.5v-4A1.5 1.5 0 0 0 12 3M4 1.5a3 3 0 0 0-3 3v4a3 3 0 0 0 3 3h3.25V13h-2.5a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5h-2.5v-1.5H12a3 3 0 0 0 3-3v-4a3 3 0 0 0-3-3z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  terminal: {
    source: 'Terminal',
    sourceFile: 'svgs/terminal.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M12 3.5H4A1.5 1.5 0 0 0 2.5 5v6A1.5 1.5 0 0 0 4 12.5h8a1.5 1.5 0 0 0 1.5-1.5V5A1.5 1.5 0 0 0 12 3.5M4 2a3 3 0 0 0-3 3v6a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3V5a3 3 0 0 0-3-3zm.47 8.53a.75.75 0 0 1 0-1.06L5.94 8 4.47 6.53a.75.75 0 0 1 1.06-1.06l2 2a.75.75 0 0 1 0 1.06l-2 2a.75.75 0 0 1-1.06 0M8.75 9.5a.75.75 0 0 0 0 1.5h2.5a.75.75 0 0 0 0-1.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  ideas: {
    source: 'Bulb',
    sourceFile: 'svgs/bulb.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'g',
        attributes: { fill: 'currentColor' },
        children: [
          {
            tag: 'path',
            attributes: {
              fillRule: 'evenodd',
              d: 'M6.26 15.109a4 4 0 0 0 3.48 0l.13-.063a2 2 0 0 0 1.13-1.8v-.468c0-1.352.776-2.557 1.54-3.673a5.5 5.5 0 1 0-9.08 0C4.224 10.221 5 11.426 5 12.779v.467a2 2 0 0 0 1.13 1.801zm2.828-1.35.13-.064a.5.5 0 0 0 .282-.45v-.467q0-.255.025-.5a5.33 5.33 0 0 1-3.05 0q.024.245.025.5v.467a.5.5 0 0 0 .282.45l.13.063a2.5 2.5 0 0 0 2.176 0m-4.39-5.501c.394.576.891 1.302 1.263 2.148a3.79 3.79 0 0 0 4.078 0c.372-.846.869-1.572 1.264-2.148a4 4 0 1 0-6.605 0',
              clipRule: 'evenodd',
            },
          },
          {
            tag: 'path',
            attributes: {
              d: 'M8 3.5A.75.75 0 0 0 8 5a1 1 0 0 1 1 1 .75.75 0 0 0 1.5 0A2.5 2.5 0 0 0 8 3.5',
            },
          },
        ],
      },
    ],
  },
  'rail-ideas': {
    source: 'Bulb',
    sourceFile: 'svgs/bulb.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'g',
        attributes: { fill: 'currentColor' },
        children: [
          {
            tag: 'path',
            attributes: {
              fillRule: 'evenodd',
              d: 'M6.26 15.109a4 4 0 0 0 3.48 0l.13-.063a2 2 0 0 0 1.13-1.8v-.468c0-1.352.776-2.557 1.54-3.673a5.5 5.5 0 1 0-9.08 0C4.224 10.221 5 11.426 5 12.779v.467a2 2 0 0 0 1.13 1.801zm2.828-1.35.13-.064a.5.5 0 0 0 .282-.45v-.467q0-.255.025-.5a5.33 5.33 0 0 1-3.05 0q.024.245.025.5v.467a.5.5 0 0 0 .282.45l.13.063a2.5 2.5 0 0 0 2.176 0m-4.39-5.501c.394.576.891 1.302 1.263 2.148a3.79 3.79 0 0 0 4.078 0c.372-.846.869-1.572 1.264-2.148a4 4 0 1 0-6.605 0',
              clipRule: 'evenodd',
            },
          },
          {
            tag: 'path',
            attributes: {
              d: 'M8 3.5A.75.75 0 0 0 8 5a1 1 0 0 1 1 1 .75.75 0 0 0 1.5 0A2.5 2.5 0 0 0 8 3.5',
            },
          },
        ],
      },
    ],
  },
  memory: {
    source: 'BookOpen',
    sourceFile: 'svgs/book-open.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M7.345 2.634q.136.069.268.145L8 3l.387-.221q.133-.076.268-.145a6.7 6.7 0 0 1 6.052-.03c.486.242.793.74.793 1.283v8.938c0 .65-.526 1.175-1.175 1.175h-.04c-.187 0-.37-.05-.529-.146a4.8 4.8 0 0 0-4.61-.177l-.199.1A2.1 2.1 0 0 1 8 14h-.117a1.6 1.6 0 0 1-.726-.171l-.233-.117a4.94 4.94 0 0 0-4.748.183.74.74 0 0 1-.381.105h-.12A1.175 1.175 0 0 1 .5 12.825V3.887c0-.543.307-1.04.793-1.284a6.7 6.7 0 0 1 6.052.03m1.405 9.572V4.3l.382-.218A5.2 5.2 0 0 1 14 3.927v8.357a6.3 6.3 0 0 0-5.25-.078m-1.5.005V4.299l-.382-.218A5.2 5.2 0 0 0 2 3.927v8.365a6.44 6.44 0 0 1 5.25-.082',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  goals: {
    source: 'SquareCheck',
    sourceFile: 'svgs/square-check.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M4.5 3h7A1.5 1.5 0 0 1 13 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 11.5v-7A1.5 1.5 0 0 1 4.5 3m-3 1.5a3 3 0 0 1 3-3h7a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7a3 3 0 0 1-3-3zm10.092 1.46a.75.75 0 0 0-1.184-.92L7.43 8.869l-1.4-1.4A.75.75 0 0 0 4.97 8.53l2 2a.75.75 0 0 0 1.122-.07z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'rail-items': {
    source: 'SquareListUl',
    sourceFile: 'svgs/square-list-ul.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M4.5 3h7A1.5 1.5 0 0 1 13 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 11.5v-7A1.5 1.5 0 0 1 4.5 3m-3 1.5a3 3 0 0 1 3-3h7a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7a3 3 0 0 1-3-3zm4.75.75a1 1 0 1 1-2 0 1 1 0 0 1 2 0m1 0A.75.75 0 0 1 8 4.5h2.75a.75.75 0 0 1 0 1.5H8a.75.75 0 0 1-.75-.75M5.25 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2m1 1.75a1 1 0 1 1-2 0 1 1 0 0 1 2 0M8 7.25a.75.75 0 0 0 0 1.5h2.75a.75.75 0 0 0 0-1.5zm-.75 3.5A.75.75 0 0 1 8 10h2.75a.75.75 0 0 1 0 1.5H8a.75.75 0 0 1-.75-.75',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  checklist: {
    source: 'ListCheck',
    sourceFile: 'svgs/list-check.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M5.28 2.22a.75.75 0 0 1 0 1.06l-2 2a.75.75 0 0 1-1.06 0l-1-1a.75.75 0 0 1 1.06-1.06l.47.47 1.47-1.47a.75.75 0 0 1 1.06 0M6.5 3.75c0 .414.336.75.75.75h7a.75.75 0 0 0 0-1.5h-7a.75.75 0 0 0-.75.75m.75 3.5a.75.75 0 0 0 0 1.5h7a.75.75 0 0 0 0-1.5zm-1.97.03a.75.75 0 0 0-1.06-1.06L2.75 7.69l-.47-.47a.75.75 0 0 0-1.06 1.06l1 1a.75.75 0 0 0 1.06 0zm0 3.19a.75.75 0 0 1 0 1.06l-2 2a.75.75 0 0 1-1.06 0l-1-1a.75.75 0 1 1 1.06-1.06l.47.47 1.47-1.47a.75.75 0 0 1 1.06 0m1.97 1.03a.75.75 0 0 0 0 1.5h7a.75.75 0 0 0 0-1.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  sliders: {
    source: 'Sliders',
    sourceFile: 'svgs/sliders.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M7.5 5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0m1.405.75a3.001 3.001 0 0 1-5.81 0H1.747a.75.75 0 0 1 0-1.5h1.348a3.001 3.001 0 0 1 5.81 0h5.345a.75.75 0 0 1 0 1.5zm-7.158 4.5h5.345a3.001 3.001 0 0 1 5.811 0h1.347a.75.75 0 1 1 0 1.5h-1.347a3.001 3.001 0 0 1-5.81 0H1.746a.75.75 0 0 1 0-1.5m8.25-.75a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  storage: {
    source: 'HardDrive',
    sourceFile: 'svgs/hard-drive.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M12 8.5a1.5 1.5 0 0 1 1.5 1.5v1a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 11v-1A1.5 1.5 0 0 1 4 8.5zm.89-1.366L11.488 4.33a1.5 1.5 0 0 0-1.342-.829H5.854a1.5 1.5 0 0 0-1.342.83L3.11 7.133A3 3 0 0 1 4 7h8a3 3 0 0 1 .89.134M15 9.18V11a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3V9.18a5 5 0 0 1 .528-2.236L3.17 3.658A3 3 0 0 1 5.854 2h4.292a3 3 0 0 1 2.683 1.658l1.643 3.286A5 5 0 0 1 15 9.18m-6 .57a.75.75 0 0 0 0 1.5h2.5a.75.75 0 0 0 0-1.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  apps: {
    source: 'Shapes3',
    sourceFile: 'svgs/shapes-3.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'g',
        attributes: { clipPath: 'url(#a)' },
        children: [
          {
            tag: 'path',
            attributes: {
              fill: 'currentColor',
              fillRule: 'evenodd',
              d: 'M8 2.075 10.193 6H5.807zM6.909.953a1.25 1.25 0 0 1 2.182 0l2.62 4.687A1.25 1.25 0 0 1 10.62 7.5H5.38a1.25 1.25 0 0 1-1.09-1.86zM4 15.25a3.5 3.5 0 1 1 .001-6.999A3.5 3.5 0 0 1 4 15.25m2-3.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0m8 1.75h-3.5V10H14zM9 9.75c0-.69.56-1.25 1.25-1.25h4c.69 0 1.25.56 1.25 1.25v4c0 .69-.56 1.25-1.25 1.25h-4C9.56 15 9 14.44 9 13.75z',
              clipRule: 'evenodd',
            },
          },
        ],
      },
      {
        tag: 'defs',
        attributes: {},
        children: [
          {
            tag: 'clipPath',
            attributes: { id: 'a' },
            children: [{ tag: 'path', attributes: { fill: 'currentColor', d: 'M0 0h16v16H0z' } }],
          },
        ],
      },
    ],
  },
  person: {
    source: 'Person',
    sourceFile: 'svgs/person.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          d: 'M8 8.5c3.85 0 7 2.5 7 4.5a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2c0-2 3.15-4.5 7-4.5M8 10c-1.61 0-3.064.526-4.092 1.234C2.798 12.001 2.5 12.733 2.5 13a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5c0-.267-.297-1-1.408-1.766C11.064 10.526 9.609 10 8 10m0-9a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7m0 1.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
        },
      },
    ],
  },
  puzzle: {
    source: 'Puzzle',
    sourceFile: 'svgs/puzzle.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M5.731 4H4.5A1.5 1.5 0 0 0 3 5.5v.377a2.72 2.72 0 0 1 0 5.246v.377A1.5 1.5 0 0 0 4.5 13h.377a2.72 2.72 0 0 1 5.246 0h.377a1.5 1.5 0 0 0 1.5-1.5v-1.232l1-.353a1.501 1.501 0 0 0 0-2.83l-1-.354V5.5A1.5 1.5 0 0 0 10.5 4H9.269l-.354-1a1.501 1.501 0 0 0-2.83 0zM8.9 14.5l-.204-1.02a1.22 1.22 0 0 0-2.392 0L6.1 14.5H4.5a3 3 0 0 1-3-3V9.9l1.02-.204a1.22 1.22 0 0 0 0-2.392L1.5 7.1V5.5a3 3 0 0 1 3-3h.17a3.001 3.001 0 0 1 5.66 0h.17a3 3 0 0 1 3 3v.17a3.001 3.001 0 0 1 0 5.66v.17a3 3 0 0 1-3 3z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  paperclip: {
    source: 'Paperclip',
    sourceFile: 'svgs/paperclip.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm9.77 10.73.01-.01 3.08-3.08a3.889 3.889 0 1 0-5.5-5.5L4.73 4.77l-.01.01-1.667 1.666a5.303 5.303 0 0 0 7.5 7.5l3.167-3.166a.75.75 0 1 0-1.061-1.06l-3.166 3.166a3.803 3.803 0 1 1-5.379-5.379L5.33 6.291l.011-.01L8.421 3.2a2.39 2.39 0 0 1 3.38 3.378l-1.13 1.13-.012.012-2.995 2.994a.975.975 0 1 1-1.378-1.378L9.28 6.34a.75.75 0 0 0-1.06-1.06L5.225 8.274a2.475 2.475 0 0 0 3.5 3.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  file: {
    source: 'FileText',
    sourceFile: 'svgs/file-text.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M5 13.5h6a1.5 1.5 0 0 0 1.5-1.5V7.243a1.5 1.5 0 0 0-.44-1.061L8.819 2.939a1.5 1.5 0 0 0-1.06-.439H5A1.5 1.5 0 0 0 3.5 4v8A1.5 1.5 0 0 0 5 13.5m9-6.257a3 3 0 0 0-.879-2.122L9.88 1.88A3 3 0 0 0 7.757 1H5a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3zM5 8.25a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5A.75.75 0 0 1 5 8.25m.75 2.25a.75.75 0 0 0 0 1.5h2.5a.75.75 0 0 0 0-1.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'file-check': {
    source: 'FileCheck',
    sourceFile: 'svgs/file-check.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M11 13.5H5A1.5 1.5 0 0 1 3.5 12V4A1.5 1.5 0 0 1 5 2.5h2.757a1.5 1.5 0 0 1 1.061.44l3.243 3.242a1.5 1.5 0 0 1 .439 1.06V12a1.5 1.5 0 0 1-1.5 1.5m2.121-8.379A3 3 0 0 1 14 7.243V12a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3h2.757a3 3 0 0 1 2.122.879zM10.85 7.65a.75.75 0 1 0-1.2-.9L7.469 9.658 6.28 8.47a.75.75 0 0 0-1.06 1.06l1.8 1.8a.75.75 0 0 0 1.13-.08z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  binoculars: {
    source: 'Binoculars',
    sourceFile: 'svgs/binoculars.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'g',
        attributes: { clipPath: 'url(#binoculars-clip)' },
        children: [
          {
            tag: 'path',
            attributes: {
              fill: 'currentColor',
              fillRule: 'evenodd',
              d: 'M1.522 10.68a2.14 2.14 0 0 0 2.11 1.82 2.125 2.125 0 1 0-2.11-1.82M3.64 14h-.015a3.626 3.626 0 0 1-3.558-2.927 3.6 3.6 0 0 1 .256-2.212L2.98 2.98a2.516 2.516 0 0 1 4.802 1.237L7.673 5.6a1.5 1.5 0 0 1 .655 0l-.11-1.382a2.516 2.516 0 0 1 4.801-1.237l2.658 5.88a3.6 3.6 0 0 1 .256 2.213A3.626 3.626 0 0 1 12.375 14h-.015a3.64 3.64 0 0 1-3.628-3.35l-.174-2.176A.96.96 0 0 0 8 8.312a.96.96 0 0 0-.558.162l-.174 2.176A3.64 3.64 0 0 1 3.64 14m-.015-7.25c.91 0 1.742.336 2.379.89l.283-3.542a1.016 1.016 0 0 0-1.94-.5L2.89 6.825a3.6 3.6 0 0 1 .736-.075m10.853 3.93q.022-.15.022-.305a2.125 2.125 0 1 0-2.132 2.125 2.14 2.14 0 0 0 2.11-1.82m-2.826-7.082 1.459 3.227a3.61 3.61 0 0 0-3.115.815l-.283-3.542a1.016 1.016 0 0 1 1.94-.5',
              clipRule: 'evenodd',
            },
          },
        ],
      },
      {
        tag: 'defs',
        attributes: {},
        children: [
          {
            tag: 'clipPath',
            attributes: { id: 'binoculars-clip' },
            children: [{ tag: 'path', attributes: { fill: 'currentColor', d: 'M0 0h16v16H0z' } }],
          },
        ],
      },
    ],
  },
  menu: {
    source: 'Bars',
    sourceFile: 'svgs/bars.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M1.25 3.25A.75.75 0 0 1 2 2.5h12A.75.75 0 0 1 14 4H2a.75.75 0 0 1-.75-.75m0 4.75A.75.75 0 0 1 2 7.25h12a.75.75 0 0 1 0 1.5H2A.75.75 0 0 1 1.25 8M2 12a.75.75 0 0 0 0 1.5h12a.75.75 0 0 0 0-1.5z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  more: {
    source: 'Ellipsis',
    sourceFile: 'svgs/ellipsis.svg',
    viewBox: '0 0 16 16',
    nodes: [
      { tag: 'circle', attributes: { cx: '3', cy: '8', r: '1', fill: 'currentColor' } },
      { tag: 'circle', attributes: { cx: '8', cy: '8', r: '1', fill: 'currentColor' } },
      { tag: 'circle', attributes: { cx: '13', cy: '8', r: '1', fill: 'currentColor' } },
    ],
  },
  list: {
    source: 'ListUl',
    sourceFile: 'svgs/list-ul.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M2.5 5a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5m3.25-2a.75.75 0 0 0 0 1.5h8.5a.75.75 0 0 0 0-1.5zm0 8.5a.75.75 0 0 0 0 1.5h8.5a.75.75 0 0 0 0-1.5zM5 8a.75.75 0 0 1 .75-.75h8.5a.75.75 0 0 1 0 1.5h-8.5A.75.75 0 0 1 5 8M3.75 8a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0M2.5 13.5a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  pin: {
    source: 'Pin',
    sourceFile: 'svgs/pin.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M10.5 2.255v-.01c.003-.03.013-.157-.361-.35C9.703 1.668 8.967 1.5 8 1.5s-1.703.169-2.138.394c-.375.194-.365.32-.362.351v.01c-.003.03-.013.157.362.35C6.297 2.832 7.033 3 8 3s1.703-.169 2.139-.394c.374-.194.364-.32.361-.351M8 4.5c.506 0 .99-.04 1.436-.118l.84 2.352.253.707.717.221c.648.2 1.055.44 1.277.65.192.18.227.31.227.438 0 .14-.055.488-.937.878-.869.384-2.2.622-3.813.622s-2.944-.238-3.813-.622c-.882-.39-.937-.738-.937-.878 0-.128.035-.259.227-.439.222-.209.629-.448 1.277-.649l.717-.221.253-.707.84-2.352c.445.079.93.118 1.436.118m4-2.25c0 .738-.433 1.294-1.136 1.669l.825 2.31c1.553.48 2.561 1.32 2.561 2.52 0 1.854-2.402 2.848-5.5 2.985V15a.75.75 0 0 1-1.5 0v-3.266c-3.098-.136-5.5-1.131-5.5-2.984 0-1.2 1.008-2.04 2.561-2.52l.825-2.311C4.433 3.544 4 2.988 4 2.25 4 .75 5.79 0 8 0s4 .75 4 2.25',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  plus: {
    source: 'Plus',
    sourceFile: 'svgs/plus.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M8 1.75a.75.75 0 0 1 .75.75v4.75h4.75a.75.75 0 0 1 0 1.5H8.75v4.75a.75.75 0 0 1-1.5 0V8.75H2.5a.75.75 0 0 1 0-1.5h4.75V2.5A.75.75 0 0 1 8 1.75',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  close: {
    source: 'Xmark',
    sourceFile: 'svgs/xmark.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M3.47 3.47a.75.75 0 0 1 1.06 0L8 6.94l3.47-3.47a.75.75 0 1 1 1.06 1.06L9.06 8l3.47 3.47a.75.75 0 1 1-1.06 1.06L8 9.06l-3.47 3.47a.75.75 0 0 1-1.06-1.06L6.94 8 3.47 4.53a.75.75 0 0 1 0-1.06',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  back: {
    source: 'ChevronLeft',
    sourceFile: 'svgs/chevron-left.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M10.53 2.97a.75.75 0 0 1 0 1.06L6.56 8l3.97 3.97a.75.75 0 1 1-1.06 1.06l-4.5-4.5a.75.75 0 0 1 0-1.06l4.5-4.5a.75.75 0 0 1 1.06 0',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  arrow: {
    source: 'ArrowUp',
    sourceFile: 'svgs/arrow-up.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M8 14.75a.75.75 0 0 1-.75-.75V3.81L4.53 6.53a.75.75 0 0 1-1.06-1.06l4-4a.75.75 0 0 1 1.06 0l4 4a.75.75 0 0 1-1.06 1.06L8.75 3.81V14a.75.75 0 0 1-.75.75',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'arrow-down': {
    source: 'ArrowDown',
    sourceFile: 'svgs/arrow-down.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M8 1.25a.75.75 0 0 1 .75.75v10.19l2.72-2.72a.75.75 0 1 1 1.06 1.06l-4 4a.75.75 0 0 1-1.06 0l-4-4a.75.75 0 1 1 1.06-1.06l2.72 2.72V2A.75.75 0 0 1 8 1.25',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  chevron: {
    source: 'ChevronDown',
    sourceFile: 'svgs/chevron-down.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M2.97 5.47a.75.75 0 0 1 1.06 0L8 9.44l3.97-3.97a.75.75 0 1 1 1.06 1.06l-4.5 4.5a.75.75 0 0 1-1.06 0l-4.5-4.5a.75.75 0 0 1 0-1.06',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  check: {
    source: 'Check',
    sourceFile: 'svgs/check.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M13.488 3.43a.75.75 0 0 1 .081 1.058l-6 7a.75.75 0 0 1-1.1.042l-3.5-3.5A.75.75 0 0 1 4.03 6.97l2.928 2.927 5.473-6.385a.75.75 0 0 1 1.057-.081',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  stop: {
    source: 'StopFill',
    sourceFile: 'svgs/stop-fill.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M4.5 1.5a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h7a3 3 0 0 0 3-3v-7a3 3 0 0 0-3-3z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  mic: {
    source: 'Microphone',
    sourceFile: 'svgs/microphone.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M9.5 7V3.5a1.5 1.5 0 1 0-3 0V7a1.5 1.5 0 1 0 3 0M8 .5a3 3 0 0 0-3 3V7a3 3 0 0 0 6 0V3.5a3 3 0 0 0-3-3m.75 12.454A6 6 0 0 0 14 7v-.25a.75.75 0 0 0-1.5 0V7a4.5 4.5 0 1 1-9 0v-.25a.75.75 0 0 0-1.5 0V7c0 3.06 2.29 5.585 5.25 5.954v1.796a.75.75 0 0 0 1.5 0z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  clock: {
    source: 'Clock',
    sourceFile: 'svgs/clock.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0M15 8A7 7 0 1 1 1 8a7 7 0 0 1 14 0M8.75 4.5a.75.75 0 0 0-1.5 0V8a.75.75 0 0 0 .3.6l2 1.5a.75.75 0 1 0 .9-1.2l-1.7-1.275z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  calendar: {
    source: 'Calendar',
    sourceFile: 'svgs/calendar.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M5.25 5.497a.75.75 0 0 1-.75-.75V4A1.5 1.5 0 0 0 3 5.5v1h10v-1A1.5 1.5 0 0 0 11.5 4v.75a.75.75 0 0 1-1.5 0V4H6v.747a.75.75 0 0 1-.75.75M10 2.5H6v-.752a.75.75 0 1 0-1.5 0V2.5a3 3 0 0 0-3 3v6a3 3 0 0 0 3 3h7a3 3 0 0 0 3-3v-6a3 3 0 0 0-3-3v-.75a.75.75 0 0 0-1.5 0zM3 8v3.5A1.5 1.5 0 0 0 4.5 13h7a1.5 1.5 0 0 0 1.5-1.5V8z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  mail: {
    source: 'Envelope',
    sourceFile: 'svgs/envelope.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M3.5 4h9c.25 0 .485.06.692.169L8.75 7.5a1.25 1.25 0 0 1-1.5 0L2.808 4.169C3.015 4.06 3.251 4 3.5 4M2.001 5.438 2 5.5v5A1.5 1.5 0 0 0 3.5 12h9a1.5 1.5 0 0 0 1.5-1.5v-5l-.001-.062L9.65 8.7a2.75 2.75 0 0 1-3.3 0zM.5 5.5a3 3 0 0 1 3-3h9a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3h-9a3 3 0 0 1-3-3z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  link: {
    source: 'Link',
    sourceFile: 'svgs/link.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M3.47 6.53a.75.75 0 0 1 1.06 1.061l-.727.727a2.743 2.743 0 0 0 3.879 3.879l.727-.727a.75.75 0 0 1 1.06 1.06l-.726.727a4.243 4.243 0 0 1-6-6zm8 1.879a.75.75 0 0 0 1.06 1.06l.727-.726a4.243 4.243 0 0 0-6-6l-.727.727a.75.75 0 0 0 1.061 1.06l.727-.727a2.743 2.743 0 0 1 3.879 3.879zm-.94-1.879a.75.75 0 1 0-1.06-1.06l-4 4a.75.75 0 1 0 1.06 1.06z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  shield: {
    source: 'Shield',
    sourceFile: 'svgs/shield.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm3.003 4.702 4.22-2.025a1.8 1.8 0 0 1 1.554 0l4.22 2.025a.89.89 0 0 1 .503.8V6a8.55 8.55 0 0 1-3.941 7.201l-.986.631a1.06 1.06 0 0 1-1.146 0l-.986-.63A8.55 8.55 0 0 1 2.5 6v-.498c0-.341.196-.652.503-.8m3.57-3.377L2.354 3.35A2.39 2.39 0 0 0 1 5.502V6a10.05 10.05 0 0 0 4.632 8.465l.986.63a2.56 2.56 0 0 0 2.764 0l.986-.63A10.05 10.05 0 0 0 15 6v-.498c0-.918-.526-1.755-1.354-2.152l-4.22-2.025a3.3 3.3 0 0 0-2.852 0M8.47 9.97a.75.75 0 1 0 1.06 1.06c.575-.574 1.118-1.398 1.516-2.195.386-.772.704-1.653.704-2.335a.75.75 0 0 0-1.5 0c0 .318-.182.937-.546 1.665-.352.703-.809 1.379-1.234 1.805',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'shield-check': {
    source: 'ShieldCheck',
    sourceFile: 'svgs/shield-check.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm3.003 4.702 4.22-2.025a1.8 1.8 0 0 1 1.554 0l4.22 2.025a.89.89 0 0 1 .503.8V6a8.55 8.55 0 0 1-3.941 7.201l-.986.631a1.06 1.06 0 0 1-1.146 0l-.986-.63A8.55 8.55 0 0 1 2.5 6v-.498c0-.341.196-.652.503-.8m3.57-3.377L2.354 3.35A2.39 2.39 0 0 0 1 5.502V6a10.05 10.05 0 0 0 4.632 8.465l.986.63a2.56 2.56 0 0 0 2.764 0l.986-.63A10.05 10.05 0 0 0 15 6v-.498c0-.918-.526-1.755-1.354-2.152l-4.22-2.025a3.3 3.3 0 0 0-2.852 0M11.1 6.45a.75.75 0 1 0-1.2-.9L7.419 8.858 6.03 7.47a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.13-.08z',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  'shield-alert': {
    source: 'ShieldExclamation',
    sourceFile: 'svgs/shield-exclamation.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'm3.003 4.702 4.22-2.025a1.8 1.8 0 0 1 1.554 0l4.22 2.025a.89.89 0 0 1 .503.8V6a8.55 8.55 0 0 1-3.941 7.201l-.986.631a1.06 1.06 0 0 1-1.146 0l-.986-.63A8.55 8.55 0 0 1 2.5 6v-.498c0-.341.196-.652.503-.8m3.57-3.377L2.354 3.35A2.39 2.39 0 0 0 1 5.502V6a10.05 10.05 0 0 0 4.632 8.465l.986.63a2.56 2.56 0 0 0 2.764 0l.986-.63A10.05 10.05 0 0 0 15 6v-.498c0-.918-.526-1.755-1.354-2.152l-4.22-2.025a3.3 3.3 0 0 0-2.852 0M8 4.75a.75.75 0 0 1 .75.75v2a.75.75 0 0 1-1.5 0v-2A.75.75 0 0 1 8 4.75m1 5.75a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
          clipRule: 'evenodd',
        },
      },
    ],
  },
  globe: {
    source: 'Globe',
    sourceFile: 'svgs/globe.svg',
    viewBox: '0 0 16 16',
    nodes: [
      {
        tag: 'path',
        attributes: {
          fill: 'currentColor',
          fillRule: 'evenodd',
          d: 'M9.208 12.346c-.485 1-.953 1.154-1.208 1.154s-.723-.154-1.208-1.154c-.372-.768-.647-1.858-.749-3.187a21 21 0 0 0 3.914 0c-.102 1.329-.377 2.419-.75 3.187m.788-4.699C9.358 7.714 8.69 7.75 8 7.75s-1.358-.036-1.996-.103c.037-1.696.343-3.075.788-3.993C7.277 2.654 7.745 2.5 8 2.5s.723.154 1.208 1.154c.445.918.75 2.297.788 3.993m1.478 1.306c-.085 1.516-.375 2.848-.836 3.874a5.5 5.5 0 0 0 2.843-4.364c-.621.199-1.295.364-2.007.49m1.918-2.043c-.572.204-1.21.379-1.901.514-.056-1.671-.354-3.14-.853-4.251a5.5 5.5 0 0 1 2.754 3.737m-8.883.514c.056-1.671.354-3.14.853-4.251A5.5 5.5 0 0 0 2.608 6.91c.572.204 1.21.379 1.901.514M2.52 8.463a5.5 5.5 0 0 0 2.843 4.364c-.46-1.026-.75-2.358-.836-3.874a15.5 15.5 0 0 1-2.007-.49M15 8A7 7 0 1 0 1 8a7 7 0 0 0 14 0',
          clipRule: 'evenodd',
        },
      },
    ],
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      source: string;
      sourceFile: string;
      viewBox: string;
      nodes: readonly IconNode[];
    }
  >
>;

export type IconName = keyof typeof iconDefinitions;
export const iconNames: readonly IconName[] = Object.freeze(
  Object.keys(iconDefinitions) as IconName[],
);

export type IconSourceMetadata = {
  readonly library: '@gravity-ui/icons' | '@heroui/react';
  readonly source: string;
  readonly version: string;
  readonly sourceFile: string;
  readonly sourceUrl: string;
};

const heroUIIconMetadata: Partial<
  Record<IconName, Pick<IconSourceMetadata, 'source' | 'sourceFile'>>
> = {
  search: { source: 'IconSearch', sourceFile: 'dist/components/icons.js' },
  close: { source: 'CloseIcon', sourceFile: 'dist/components/icons.js' },
  chevron: { source: 'IconChevronDown', sourceFile: 'dist/components/icons.js' },
  back: { source: 'IconChevronLeft', sourceFile: 'dist/components/icons.js' },
  check: {
    source: 'ListBoxItemIndicator',
    sourceFile: 'dist/components/list-box-item/list-box-item.js',
  },
};

// 工作台展示实际渲染来源；控件内置图标不冒充 Gravity 的同义图形。
export const iconMetadata: Readonly<Record<IconName, IconSourceMetadata>> = Object.freeze(
  Object.fromEntries(
    iconNames.map((name) => {
      const control = heroUIIconMetadata[name];
      const definition = iconDefinitions[name];
      return [
        name,
        control
          ? {
              library: '@heroui/react',
              version: '3.2.8',
              sourceUrl: 'https://www.npmjs.com/package/@heroui/react/v/3.2.8',
              ...control,
            }
          : {
              library: '@gravity-ui/icons',
              source: definition.source,
              version: gravityIconVersion,
              sourceFile: definition.sourceFile,
              sourceUrl: gravityIconPackageUrl,
            },
      ];
    }),
  ) as Record<IconName, IconSourceMetadata>,
);
