/**
 * What is on a desk monitor. Each painter draws into a 100×60 area; `t` is a
 * clock in seconds, offset per seat so no two screens move together.
 */
export type ScreenKind = "docs" | "code" | "design" | "tests" | "chat" | "off";

const noise = (n: number) => {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
};

const CODE_COLOURS = ["#7bdcb5", "#8fb8ff", "#ffc777", "#c7cede"];

export const SCREEN_PAINTERS: Record<ScreenKind, (g: CanvasRenderingContext2D, t: number) => void> =
  {
    docs(g, t) {
      g.fillStyle = "#fbfaf7";
      g.fillRect(0, 0, 100, 60);
      g.fillStyle = "#6a3df0";
      g.fillRect(8, 7, 38, 5);
      const at = Math.floor(t * 0.7) % 7;
      for (let i = 0; i < 7; i++) {
        g.fillStyle = i === at ? "#ffe58a" : "#d9d5cf";
        g.fillRect(8, 18 + i * 6, 60 + 24 * noise(i + Math.floor(t / 10)), 3.2);
      }
    },
    code(g, t) {
      g.fillStyle = "#141a26";
      g.fillRect(0, 0, 100, 60);
      const scroll = Math.floor(t * 1.4);
      const typed = (t * 1.4) % 1;
      for (let i = 0; i < 8; i++) {
        let x = 6 + 6 * Math.floor(3 * noise(scroll + i));
        for (let j = 0; j < 4; j++) {
          const w = 6 + 16 * noise((scroll + i) * 3.1 + j);
          if (i === 7 && (x - 6) / 80 > typed) break;
          g.fillStyle = CODE_COLOURS[Math.floor(4 * noise((scroll + i) * 5 + j))] ?? "#c7cede";
          g.fillRect(x, 6 + i * 6.4, w, 3);
          x += w + 3;
        }
      }
    },
    design(g, t) {
      g.fillStyle = "#fff6f5";
      g.fillRect(0, 0, 100, 60);
      g.fillStyle = "#f26462";
      g.beginPath();
      g.arc(30 + 6 * Math.sin(t), 28, 13, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#ffc928";
      g.fillRect(52, 14 + 4 * Math.sin(t * 1.3), 22, 22);
      g.fillStyle = "#2a9df0";
      g.beginPath();
      g.moveTo(70, 50);
      g.lineTo(88, 50);
      g.lineTo(79, 34 + 3 * Math.cos(t));
      g.fill();
    },
    tests(g, t) {
      g.fillStyle = "#10202c";
      g.fillRect(0, 0, 100, 60);
      const done = (t * 0.9) % 9;
      for (let i = 0; i < 7; i++) {
        g.fillStyle = i < done ? "#4ccb80" : "#3b4c5a";
        g.beginPath();
        g.arc(11, 10 + i * 6.8, 2.4, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = i < done ? "#bfe9cf" : "#5d6f7d";
        g.fillRect(18, 8.6 + i * 6.8, 34 + 30 * noise(i * 2.2), 2.8);
      }
    },
    chat(g, t) {
      g.fillStyle = "#fffaf0";
      g.fillRect(0, 0, 100, 60);
      const n = Math.floor(t * 0.8);
      for (let i = 0; i < 5; i++) {
        const mine = (n + i) % 2 === 0;
        const w = 30 + 34 * noise(n + i);
        g.fillStyle = mine ? "#ffc928" : "#e6e0d6";
        g.beginPath();
        g.roundRect(mine ? 94 - w : 6, 5 + i * 10.6, w, 7.5, 3.5);
        g.fill();
      }
    },
    off(g) {
      g.fillStyle = "#16181d";
      g.fillRect(0, 0, 100, 60);
    },
  };
