// XuShuxi — SpeedCubeDB CFOP numbering and reference formulas.
// https://www.speedcubedb.com/a/3x3/F2L
// https://www.speedcubedb.com/a/3x3/OLL
// https://www.speedcubedb.com/a/3x3/PLL
// Formulas are normalized to six outer faces with cubing.js. Wide and slice
// notation is replaced by equivalent outer turns up to whole-cube rotation.

export const pllAlgorithms = [
  ["Aa", "角换", "R' F R' B2 R F' R' B2 R2"],
  ["Ab", "角换", "R2 B2 R F R' B2 R F' R"],
  ["E", "角换", "B L' B' R B L B' R' B L B' R B L' B' R'"],
  ["F", "邻角换", "B' U' R' B U B' U' B' R B2 U' B' U' B U B' U B"],
  ["Ga", "邻角换", "R2 U R' U R' U' R U' R2 D U' R' U R D'"],
  ["Gb", "邻角换", "R' U' R U D' R2 U R' U R U' R U' R2 D"],
  ["Gc", "邻角换", "R2 U' R U' R U R' U R2 D' U R U' R' D"],
  ["Gd", "邻角换", "R U R' U' D R2 U' R U' R' U R' U R2 D'"],
  ["H", "棱换", "R2 L2 D' R2 L2 U2 R2 L2 D' R2 L2"],
  ["Ja", "邻角换", "B' U F' U2 B U' B' U2 B F"],
  ["Jb", "邻角换", "R U R' F' R U R' U' R' F R2 U' R'"],
  ["Na", "对角换", "R U R' U R U R' F' R U R' U' R' F R2 U' R' U2 R U' R'"],
  ["Nb", "对角换", "R' U R U' R' F' U' F R U R' F R' F' R U' R"],
  ["Ra", "邻角换", "B U' B' U' B U B D B' U' B D' B' U2 B'"],
  ["Rb", "邻角换", "R' U2 R U2 R' F R U R' U' R' F' R2"],
  ["T", "邻角换", "R U R' U' R' F R2 U' R' U' R U R' F'"],
  ["Ua", "棱换", "R2 L2 D R' L B2 R L' D R2 L2"],
  ["Ub", "棱换", "R2 L2 D' R' L B2 R L' D' R2 L2"],
  ["V", "对角换", "R' U R' U' R D' R' D R' U D' R2 U' R2 D R2"],
  ["Y", "对角换", "F R U' R' U' R U R' F' R U R' U' R' F R F'"],
  ["Z", "棱换", "R2 L2 D R2 L2 U R' L F2 R2 L2 B2 R' L"],
] as const;

// Array position plus one is the standard OLL number.
export const ollAlgorithms = [
  "R U2 R2 F R F' U2 R' F R F'", // OLL 1
  "F R U R' U' F' B U L U' L' B'", // OLL 2
  "R U B U' B' R' U' L F U F' U' L'", // OLL 3
  "R U B U' B' R' U L F U F' U' L'", // OLL 4
  "L' B2 R B R' B L", // OLL 5
  "L F2 R' F' R F' L'", // OLL 6
  "L F R' F R F2 L'", // OLL 7
  "R' F' L F' L' F2 R", // OLL 8
  "B U B' U' B' R B2 U B' U' R'", // OLL 9
  "R U R' U R' F R F' R U2 R'", // OLL 10
  "R L' R B R' B R B2 R' B R' L", // OLL 11
  "F' B F' L' F L' F' L2 F L' F B'", // OLL 12
  "L F' L' U' L F L' F' U F", // OLL 13
  "R' F R U R' F' R F U' F'", // OLL 14
  "L' B' L R' U' R U L' B L", // OLL 15
  "L F L' R U R' U' L F' L'", // OLL 16
  "R U R' U R' F R F' U2 R' F R F'", // OLL 17
  "B U2 B2 R B R' U2 F B' R B R' F'", // OLL 18
  "R L' B R B R' B' R' L R' F R F'", // OLL 19
  "L F R' F' R2 L2 B R B' R' B' R' L", // OLL 20
  "R U R' U R U' R' U R U2 R'", // OLL 21
  "R U2 R2 U' R2 U' R2 U2 R", // OLL 22
  "R2 D R' U2 R D' R' U2 R'", // OLL 23
  "L F R' F' L' F R F'", // OLL 24
  "R' F R B' R' F' R B", // OLL 25
  "B U2 B' U' B U' B'", // OLL 26
  "R U R' U R U2 R'", // OLL 27
  "L F R' F' R L' U R U' R'", // OLL 28
  "B U B' U' B U' B' R' U' R B U B'", // OLL 29
  "B U L U2 L' U' L U2 L' U' B'", // OLL 30
  "R' U' F U R U' R' F' R", // OLL 31
  "F' B U L U' L' U' F U B'", // OLL 32
  "R U R' U' R' F R F'", // OLL 33
  "L U L2 U' L' B L U L U' B'", // OLL 34
  "R U2 R2 F R F' R U2 R'", // OLL 35
  "R' U' R U' R' U R U R B' R' B", // OLL 36
  "F R U' R' U' R U R' F'", // OLL 37
  "R U R' U R U' R' U' R' F R F'", // OLL 38
  "F R' F' U' F U R U' F'", // OLL 39
  "B' R B U B' U' R' U B", // OLL 40
  "L U L' U L U2 L' B L U L' U' B'", // OLL 41
  "R' U' R U' R' U2 R F R U R' U' F'", // OLL 42
  "B' U' R' U R B", // OLL 43
  "B U L U' L' B'", // OLL 44
  "F R U R' U' F'", // OLL 45
  "R' U' R' F R F' U R", // OLL 46
  "F' L' U' L U L' U' L U F", // OLL 47
  "F R U R' U' R U R' U' F'", // OLL 48
  "R B' R2 F R2 B R2 F' R", // OLL 49
  "L' B L2 F' L2 B' L2 F L'", // OLL 50
  "B U L U' L' U L U' L' B'", // OLL 51
  "L' B' U' B U' L U L' U L", // OLL 52
  "L' B' R B' R' B R B' R' B2 L", // OLL 53
  "L F R' F R F' R' F R F2 L'", // OLL 54
  "R U2 R2 U' R U' R' U2 F R F'", // OLL 55
  "L F L' U R U' R' U R U' R' L F' L'", // OLL 56
  "R U R' U' R' L F R F' L'", // OLL 57
] as const;

// Array position plus one is the SpeedCubeDB F2L number. The last column was
// found by bidirectional HTM search of the eight lower-layer edges and four
// D-layer corners. The goal keeps the Cross and all other slots solved.
// Minimize over the four initial U alignments of each reference case.
export const f2lAlgorithms = [
  ["U R U' R'", "标态入槽", 3],
  ["F R' F' R", "标态入槽", 3],
  ["F' U' F", "标态入槽", 3],
  ["R U R'", "标态入槽", 3],
  ["U' R U R' U2 R U' R'", "顶层分块", 6],
  ["U' L F' R' F R F L'", "顶层分块", 6],
  ["U' R U2 R' U' R U2 R'", "顶层分块", 7],
  ["L' B2 R2 B R2 B L", "顶层分块", 7],
  ["U' R U' R' U F' U' F", "顶层分块", 6],
  ["U' R U R' U R U R'", "顶层分块", 6],
  ["U' R U2 R' U F' U' F", "顶层成对", 7],
  ["R U' R' U R U' R' U2 R U' R'", "顶层成对", 7],
  ["U F' U F U' F' U' F", "顶层成对", 7],
  ["U' R U' R' U R U R'", "顶层成对", 7],
  ["R L' B L U' L' B' R' L", "顶层成对", 7],
  ["R U' R' U2 F' U' F", "顶层成对", 7],
  ["R U2 R' U' R U R'", "顶层成对", 7],
  ["F' U2 F U F' U' F", "顶层成对", 7],
  ["U R U2 R' U R U' R'", "顶层分块", 6],
  ["U' F' U2 F U' F' U F", "顶层分块", 6],
  ["U2 R U R' U R U' R'", "顶层分块", 5],
  ["L F' L' U2 L F L'", "顶层分块", 5],
  ["U R U' R' U' R U' R' U R U' R'", "顶层成对", 7],
  ["F U R U' R' F' R U' R'", "顶层成对", 7],
  ["U' R' F R F' R U R'", "角在槽", 7],
  ["U R U' R' F R' F' R", "角在槽", 7],
  ["R U' R' U R U' R'", "角在槽", 6],
  ["R U R' U' F R' F' R", "角在槽", 6],
  ["R' F R F' U R U' R'", "角在槽", 6],
  ["R U R' U' R U R'", "角在槽", 6],
  ["U' R' F R F' R U' R'", "棱在槽", 6],
  ["U R U' R' U R U' R' U R U' R'", "棱在槽", 7],
  ["U' R U' R' U2 R U' R'", "棱在槽", 6],
  ["U R U R' U2 R U R'", "棱在槽", 6],
  ["U' R U R' U F' U' F", "棱在槽", 7],
  ["U F' U' F U' R U R'", "棱在槽", 7],
  ["R2 U2 F R2 F' U2 R' U R'", "双块在槽", 9],
  ["R U' R' U' R U R' U2 R U' R'", "双块在槽", 9],
  ["R U' R' U R U2 R' U R U' R'", "双块在槽", 9],
  ["L F' L' U2 L F L' R U R'", "双块在槽", 8],
  ["R U' R' L F' L' U2 L F L'", "双块在槽", 8],
] as const;
