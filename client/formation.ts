const icons = {
  full:'<path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/>',
  arrow: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  left:'<path d="m15 6-6 6 6 6"/>',
  right:'<path d="m9 6 6 6-6 6"/>',
  keyboard:'<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M5 9h.4m3 0h.4m3 0h.4m3 0h.4m3 0h.2M5 12h.4m3 0h.4m3 0h.4m3 0h.4m3 0h.2M8 15h8"/>',
  enter:'<path d="M14 4h6v16h-6M3 12h12m-5-5 5 5-5 5"/>',
  solo:'<circle cx="12" cy="7" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2"/>',
  duo:'<circle cx="8" cy="7.5" r="3.5"/><path d="M1.5 20v-1a6 6 0 0 1 6-6h1a6 6 0 0 1 6 6v1M15 4a3.5 3.5 0 0 1 0 7m2 2c3 .5 5 2.5 5 6v1"/>',
  world:'<circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4.3" ry="10"/><path d="M2 12h20"/>',
  sound:'<path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  mute:'<path d="M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6"/>',
  edit:'<path d="M3 6h6m4 0h8M3 12h12m4 0h2M3 18h2m4 0h12"/><circle cx="11" cy="6" r="2"/><circle cx="17" cy="12" r="2"/><circle cx="7" cy="18" r="2"/>',
  more:'<circle cx="5" cy="12" r="1.25"/><circle cx="12" cy="12" r="1.25"/><circle cx="19" cy="12" r="1.25"/>',
  lan:'<rect x="8" y="2" width="8" height="6" rx="1"/><path d="M12 8v4M5 16v-4h14v4"/><rect x="2" y="16" width="6" height="5" rx="1"/><rect x="16" y="16" width="6" height="5" rx="1"/>'
};
export function icon(name: keyof typeof icons) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}

// Posizioni in percentuale di mezzo campo, specchiate per i blu.
const places = [
  [], [[27,50]],
  [[16,34],[34,68]],
  [[13,50],[34,25],[34,75]],
  [[13,30],[13,70],[36,25],[36,75]],
  [[13,32],[13,68],[35,18],[35,50],[35,82]],
];

export function seats(humans: number, bots: number, it: boolean) {
  const people = humans === 1 ? (it ? "persona" : "person") : (it ? "persone" : "people");
  return `${humans} ${people} · ${bots} ${it || bots === 1 ? "bot" : "bots"}`;
}

export function formation(size: number, humans: number, it: boolean) {
  const sides = it ? ["Rossi", "Blu"] : ["Red", "Blue"];
  const marks = places[size].flatMap(([x,y], i) => sides.map((side, j) => {
    const person = 2 * i + j < humans;
    const label = !person ? "Bot" : humans === 2 ? "P" + (j + 1) : it ? "Tu" : "You";
    return `<span class="piece${j ? " blue" : ""}${person ? " person" : ""}"
      style="left:${j ? 100 - x : x}%;top:${y}%" role="img" aria-label="${side} · ${i + 1} · ${label}">
      <span class="puck">${i + 1}</span><span class="tag">${label}</span></span>`;
  })).join("");
  return `<section class="formation" aria-label="${it ? "Formazione iniziale" : "Starting lineup"}">
    <div class="sides"><span>${sides[0]}</span>${size} vs ${size}<span>${sides[1]}</span></div>
    <div class="pitch">
      <svg viewBox="0 0 300 210" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="1.25" aria-hidden="true">
        <rect x="10" y="10" width="280" height="190" rx="4"/>
        <path d="M150 10v190M10 58h43v94H10m280-94h-43v94h43M10 84H3v42h7m280-42h7v42h-7"/>
        <circle cx="150" cy="105" r="31"/><path d="M53 82q27 23 0 46m194-46q-27 23 0 46"/>
        <g transform="translate(150,105)" stroke="#213340" stroke-width=".4">
          <circle cy="1.25" r="6.25" opacity=".55" fill="#09232a"/>
          <circle r="6.25" fill="#f3f5ef"/>
          <path fill="#213340" d="M0 -2.6 L2.5 -.8 L1.6 2 H-1.6 L-2.5 -.8 Z M-2 -5.8L0 -4.4L2 -5.8Z
            M-6 -.1L-4.3 -1.3L-4 -4.7Z M6 -.1L4.3 -1.3L4 -4.7Z M2 5.8L2.7 3.8L5 3.5Z M-2 5.8L-2.7 3.8L-5 3.5Z"/>
          <path d="M0 -4.4V-2.5M-4.5 -1.5L-2 -.7M4.5 -1.5L2 -.7M-2.7 3.9L-1.4 2M2.7 3.9L1.4 2"/>
        </g>
      </svg>${marks}
    </div>
    <div class="headcount">${seats(humans, size * 2 - humans, it)}</div>
  </section>`;
}
