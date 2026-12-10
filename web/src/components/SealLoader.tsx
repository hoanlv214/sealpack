import { useId, type CSSProperties } from "react";

/**
 * Loading theo logo chữ S (hai nhánh + hình thoi giữa).
 *
 * Vòng lặp (mặc định 4.4s):
 *  0.0s  hai nhánh chữ S chạy dần từ 2 đầu vào tâm (đầu chạy sáng trắng + đuôi mờ)
 *  1.5s  gặp nhau -> hình thoi ở giữa bật sáng (pop + vòng sóng) làm điểm nhấn
 *  2.3s  hình thoi nháy lần 2, ánh sáng chạy NGƯỢC từ hình thoi ra 2 đầu, nhánh tắt dần
 *  3.9s  nghỉ ngắn rồi lặp lại
 *
 * Thuần SVG + CSS keyframes: không timer, không rAF, tự dừng khi unmount.
 * Hình học khớp logo.png 512x512 (nhánh 2 = nhánh 1 xoay 180° quanh (256,256)).
 */

const rot = (a: number[][]) => a.map(([x, y]) => [512 - x, 512 - y]);
const ARM = [
  [255, 62],
  [91, 156],
  [91, 263],
  [257, 357],
  [339, 310],
  [340, 279],
  [326, 271],
  [256, 312],
  [131, 240],
  [131, 179],
  [256, 107],
  [381, 180],
  [382, 196],
  [420, 218],
  [421, 160],
  [419, 155],
];
// Đường tâm (từ đầu ngoài -> đầu trong), dùng làm mask để "vẽ" nhánh theo chiều dài.
const PATH = [
  [444, 191.5],
  [255.5, 84.5],
  [111, 167.5],
  [111, 251.5],
  [256.5, 334.5],
  [355, 278],
];
const DIA = [
  [255.5, 231],
  [212, 256],
  [255.5, 281],
  [299, 256],
];

const pts = (a: number[][]) => a.map((p) => p.join(",")).join(" ");
const d = (a: number[][]) => "M" + a.map((p) => p.join(" ")).join("L");
const ARMS = [
  { poly: ARM, path: PATH },
  { poly: rot(ARM), path: rot(PATH) },
];

const CSS = `
.seal-loader{display:block;overflow:visible;--sl-dur:4.4s}
.seal-loader .sl-draw{stroke-dasharray:100 100;stroke-dashoffset:100;animation:sl-draw var(--sl-dur) infinite}
.seal-loader .sl-head{stroke-dasharray:5 200;stroke-dashoffset:5;animation:sl-head var(--sl-dur) infinite}
.seal-loader .sl-trail{stroke-dasharray:18 200;stroke-dashoffset:18;animation:sl-trail var(--sl-dur) infinite}
.seal-loader .sl-hot{opacity:0;animation:sl-hot var(--sl-dur) infinite}
.seal-loader .sl-dia{opacity:0;transform-box:fill-box;transform-origin:center;animation:sl-dia var(--sl-dur) infinite}
.seal-loader .sl-ring{opacity:0;transform-box:fill-box;transform-origin:center;animation:sl-ring var(--sl-dur) infinite}
@keyframes sl-draw{
 0%{stroke-dashoffset:100;animation-timing-function:cubic-bezier(.6,0,.3,1)}
 34%{stroke-dashoffset:0}
 52%{stroke-dashoffset:0;animation-timing-function:cubic-bezier(.7,0,.4,1)}
 88%{stroke-dashoffset:100}100%{stroke-dashoffset:100}}
@keyframes sl-head{
 0%{stroke-dashoffset:5;animation-timing-function:cubic-bezier(.6,0,.3,1)}
 34%{stroke-dashoffset:-95}
 52%{stroke-dashoffset:-95;animation-timing-function:cubic-bezier(.7,0,.4,1)}
 88%{stroke-dashoffset:5}100%{stroke-dashoffset:5}}
@keyframes sl-trail{
 0%{stroke-dashoffset:18;animation-timing-function:cubic-bezier(.6,0,.3,1)}
 34%{stroke-dashoffset:-82}
 52%{stroke-dashoffset:-82;animation-timing-function:cubic-bezier(.7,0,.4,1)}
 88%{stroke-dashoffset:18}100%{stroke-dashoffset:18}}
@keyframes sl-hot{0%{opacity:0}3%{opacity:1}30%{opacity:1}36%{opacity:0}52%{opacity:0}55%{opacity:1}84%{opacity:1}90%{opacity:0}100%{opacity:0}}
@keyframes sl-dia{
 0%,31%{opacity:0;transform:scale(.4)}
 37%{opacity:1;transform:scale(1.22)}
 43%,53%{opacity:1;transform:scale(1)}
 57%{opacity:1;transform:scale(1.25)}
 63%{opacity:1;transform:scale(1)}
 76%{opacity:0;transform:scale(1)}
 100%{opacity:0;transform:scale(.4)}}
@keyframes sl-ring{
 0%,35.9%{opacity:0;transform:scale(1)}
 36%{opacity:.9;transform:scale(1)}
 47%{opacity:0;transform:scale(2.6)}
 53.9%{opacity:0;transform:scale(1)}
 54%{opacity:.9;transform:scale(1)}
 65%{opacity:0;transform:scale(2.6)}
 100%{opacity:0;transform:scale(2.6)}}
@keyframes sl-breathe{0%,100%{opacity:.55}50%{opacity:1}}
@media (prefers-reduced-motion:reduce){
 .seal-loader *{animation:none!important}
 .seal-loader .sl-draw{stroke-dashoffset:0}
 .seal-loader .sl-dia{opacity:1}
 .seal-loader .sl-hot,.seal-loader .sl-ring{opacity:0}
 .seal-loader{animation:sl-breathe 2.4s ease-in-out infinite!important}}
`;

const MASK_STROKE = {
  fill: "none",
  stroke: "#fff",
  strokeWidth: 84,
  strokeLinejoin: "miter",
  strokeMiterlimit: 10,
} as const;

export interface SealLoaderProps {
  /** Cạnh của loader (px hoặc chuỗi CSS). Mặc định 96. */
  size?: number | string;
  /** Thời lượng một vòng lặp, ví dụ "3s". Mặc định 4.4s. */
  duration?: string;
  /** Nhãn đọc cho screen reader. */
  label?: string;
  className?: string;
  style?: CSSProperties;
}

export function SealLoader({ size = 96, duration, label = "Loading", className, style }: SealLoaderProps) {
  // useId có ký tự ":" -> bỏ đi để dùng an toàn trong url(#...)
  const k = "sl" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const box = typeof size === "number" ? `${size}px` : size;

  return (
    <span
      role="status"
      aria-label={label}
      className={className}
      style={{ display: "inline-block", width: box, height: box, lineHeight: 0, ...style }}
    >
      <style>{CSS}</style>
      <svg
        className="seal-loader"
        viewBox="0 0 512 512"
        width="100%"
        height="100%"
        aria-hidden="true"
        style={duration ? ({ ["--sl-dur" as string]: duration } as CSSProperties) : undefined}
      >
        <defs>
          <linearGradient id={`${k}g`} gradientUnits="userSpaceOnUse" x1="123" y1="123" x2="389" y2="389">
            <stop offset="0" stopColor="#c8f288" />
            <stop offset=".25" stopColor="#85de8e" />
            <stop offset=".5" stopColor="#3fd098" />
            <stop offset=".75" stopColor="#2eccc1" />
            <stop offset="1" stopColor="#22d1ee" />
          </linearGradient>
          <filter id={`${k}f`} filterUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
            <feGaussianBlur stdDeviation="9" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          {ARMS.map((a, i) => (
            <g key={i}>
              {(["m", "t", "h"] as const).map((m) => (
                <mask key={m} id={`${k}${m}${i}`} maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
                  <path
                    className={m === "m" ? "sl-draw" : m === "t" ? "sl-trail" : "sl-head"}
                    pathLength={100}
                    d={d(a.path)}
                    {...MASK_STROKE}
                  />
                </mask>
              ))}
            </g>
          ))}
        </defs>

        {/* Khung mờ của logo (luôn hiện) */}
        <g fill="#fff" fillOpacity=".07">
          {ARMS.map((a, i) => (
            <polygon key={i} points={pts(a.poly)} />
          ))}
          <polygon points={pts(DIA)} />
        </g>

        {/* Phần đã "vẽ" của hai nhánh (gradient logo) */}
        <g filter={`url(#${k}f)`}>
          {ARMS.map((a, i) => (
            <g key={i} mask={`url(#${k}m${i})`}>
              <polygon points={pts(a.poly)} fill={`url(#${k}g)`} />
            </g>
          ))}
        </g>

        {/* Đầu chạy: lõi trắng + đuôi mờ */}
        <g className="sl-hot" filter={`url(#${k}f)`}>
          {ARMS.map((a, i) => (
            <g key={i}>
              <g mask={`url(#${k}t${i})`}>
                <polygon points={pts(a.poly)} fill="#c9fdea" fillOpacity=".55" />
              </g>
              <g mask={`url(#${k}h${i})`}>
                <polygon points={pts(a.poly)} fill="#fff" />
              </g>
            </g>
          ))}
        </g>

        {/* Điểm nhấn: vòng sóng + hình thoi */}
        <polygon
          className="sl-ring"
          points={pts(DIA)}
          fill="none"
          stroke="#9cf8de"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
        <polygon className="sl-dia" points={pts(DIA)} fill={`url(#${k}g)`} filter={`url(#${k}f)`} />
      </svg>
    </span>
  );
}

export default SealLoader;
