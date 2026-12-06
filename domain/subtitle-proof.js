// 双眼镜字幕烧录·校样素材（题目给定的唯一标准样例）。
//
// 两闪图的甲/乙红参考为 (1/2,1/4) / (1/2,3/4)，容差 1/16；
// 两头贴甲、乙却分别读乙、甲（贴签互换）。底光为零，每格通道仅零码与满码可选。
// 头一左右红目标 (1,1/4)，头二 (1/4,1)；仅头一右点要求 1/8 绿，
// 其余绿蓝为零且无容差。两枚候选左格通道的满码均向乙/甲左点添红 1、1/4，
// 首枚另向乙右点添红 1/4；右格满码向乙/甲右点添红 1/4、1，另添乙右绿 1/8。
// 求解结论：点亮后列左格（left-second 满码、首枚保持零码）与右格。

export const PROOF_TOLERANCE = 1 / 16;

export function subtitleProofJob() {
  return {
    version: 1,
    kind: 'dual-glasses-subtitle',
    name: '校样：拼幕校光双眼镜字幕烧录',
    tolerance: PROOF_TOLERANCE,
    channels: ['R', 'G', 'B'],
    exactUnlisted: true,
    flashes: [
      {id: 'f1', label: '闪图一'},
      {id: 'f2', label: '闪图二'}
    ],
    models: [
      {id: 'jia', label: '甲', references: {
        f1: {R: 1 / 2},
        f2: {R: 1 / 4}
      }},
      {id: 'yi', label: '乙', references: {
        f1: {R: 1 / 2},
        f2: {R: 3 / 4}
      }}
    ],
    heads: [
      {id: 'h1', label: '头一', sticker: '甲', readings: {
        f1: {R: 1 / 2}, // 贴甲签，实读乙型号参考
        f2: {R: 3 / 4}
      }},
      {id: 'h2', label: '头二', sticker: '乙', readings: {
        f1: {R: 1 / 2}, // 贴乙签，实读甲型号参考
        f2: {R: 1 / 4}
      }}
    ],
    points: [
      {id: 'L', label: '左点'},
      {id: 'R', label: '右点'}
    ],
    base: {
      jia: {
        L: {R: 0, G: 0, B: 0},
        R: {R: 0, G: 0, B: 0}
      },
      yi: {
        L: {R: 0, G: 0, B: 0},
        R: {R: 0, G: 0, B: 0}
      }
    },
    targets: {
      h1: {
        L: {R: 1},
        R: {R: 1 / 4, G: 1 / 8}
      },
      h2: {
        L: {R: 1 / 4},
        R: {R: 1}
      }
    },
    machines: [
      {id: 'left-machine', label: '左格'},
      {id: 'right-machine', label: '右格'}
    ],
    channels: [
      {
        id: 'left-first',
        machine: 'left-machine',
        label: '左格候选一（首枚）',
        codes: [
          {id: 'zero', code: 0, drive: 0, label: '零码'},
          {
            id: 'full',
            code: 1,
            drive: 255,
            label: '首枚左格满码',
            note: '向乙/甲左点添红 1、1/4；另向乙右点添红 1/4',
            increments: {
              yi: {
                L: {R: 1},
                R: {R: 1 / 4}
              },
              jia: {
                L: {R: 1 / 4}
              }
            }
          }
        ]
      },
      {
        id: 'left-second',
        machine: 'left-machine',
        label: '左格候选二（后列）',
        codes: [
          {id: 'zero', code: 0, drive: 0, label: '零码'},
          {
            id: 'full',
            code: 1,
            drive: 255,
            label: '后列左格满码',
            note: '向乙/甲左点添红 1、1/4；无右点附加贡献',
            increments: {
              yi: {
                L: {R: 1}
              },
              jia: {
                L: {R: 1 / 4}
              }
            }
          }
        ]
      },
      {
        id: 'right',
        machine: 'right-machine',
        label: '右格通道',
        codes: [
          {id: 'zero', code: 0, drive: 0, label: '零码'},
          {
            id: 'full',
            code: 1,
            drive: 255,
            label: '右格满码',
            note: '向乙/甲右点添红 1/4、1；另添乙右绿 1/8',
            increments: {
              yi: {
                R: {R: 1 / 4, G: 1 / 8}
              },
              jia: {
                R: {R: 1}
              }
            }
          }
        ]
      }
    ]
  };
}

export function cloneProofJob(job = subtitleProofJob()) {
  return JSON.parse(JSON.stringify(job));
}

// 变异一：去掉第二闪图（仅留闪图一）-> 两个型号在该闪图红参考同为 1/2，应待辨认。
export function proofWithoutSecondFlash(job = subtitleProofJob()) {
  const next = cloneProofJob(job);
  next.flashes = next.flashes.filter((flash) => flash.id !== 'f2');
  for (const model of next.models) delete model.references.f2;
  for (const head of next.heads) delete head.readings.f2;
  return next;
}

// 变异二：恢复完整读数后，单改头二末读数（第二闪图红）为 3/4 -> 校验不符。
export function proofWithHeadTwoLastReading(job, value) {
  const next = cloneProofJob(job);
  const headTwo = next.heads.find((head) => head.id === 'h2');
  headTwo.readings.f2.R = value;
  return next;
}

// 变异三：恢复读数但删去右格满码的乙右绿贡献 -> 型号可辨认、烧录无解。
export function proofWithoutRightGreen(job = subtitleProofJob()) {
  const next = cloneProofJob(job);
  const right = next.channels.find((channel) => channel.id === 'right');
  const full = right.codes.find((code) => code.id === 'full');
  delete full.increments.yi.R.G;
  return next;
}

// 计划码集：首枚左格保持零码，点亮后列左格与右格满码（两头共用）。
export const PLANNED_ASSIGNMENT = {
  'left-first': 'zero',
  'left-second': 'full',
  right: 'full'
};

// 对换左格码后的现场实烧码集：误燃首枚、后列归零。
export const SWAPPED_LEFT_ASSIGNMENT = {
  'left-first': 'full',
  'left-second': 'zero',
  right: 'full'
};
