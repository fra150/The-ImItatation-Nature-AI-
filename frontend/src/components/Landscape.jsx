// Piccole illustrazioni di sfondo. Non rappresentano serie di dati.
function Pines({ x, y, height, count, step }) {
  return Array.from({ length: count }, (_, i) => {
    const h = height * (0.54 + 0.46 * Math.cos(i * 3.78 + x) ** 2);
    return <path key={i} transform={`translate(${x + i * step} ${y + 3 * Math.sin(i + x)}) scale(${h / 32})`}
      d="M0-32 -4-21 -2-22 -6-14 -3-15 -8-6 -5-7 -9-1 -1-2 -1 3 1 3 1-2 9-1 5-7 8-6 3-15 6-14 2-22 4-21Z"/>;
  });
}

function Aircraft() {
  return <g transform="translate(113 39) rotate(-8)" stroke="currentColor" fill="currentColor" strokeLinejoin="round">
    <path d="M-26-5 -9 0 -7-3H7L9 0 26-5 25-2 9 4 5 7H-5L-9 4 -25-2Z"/>
    <path d="M-5 6 -11 13m16-7 6 7" fill="none" strokeWidth="2"/>
    <rect x="-3" y="7" width="6" height="4" rx="1"/>
    {[-25,25].map(x=><g key={x} transform={`translate(${x} -6)`}><rect x="-3" y="-2" width="6" height="5" rx="1"/><path d="M0-2v-3m-12 0h24" strokeLinecap="round" strokeWidth="1.7"/></g>)}
  </g>;
}

export default function Landscape({ kind }) {
  const mountain = kind === 'areas';
  return <svg viewBox="0 0 176 115" aria-hidden="true" className="na-land" preserveAspectRatio="xMaxYMax meet" fill="currentColor">
    <circle cx={mountain ? 85 : 128} cy={mountain ? 51 : 53} r={kind==='fires'? 22 : 14} opacity={kind==='drones' ? 0 : .18}/>
    {kind !== 'drones' && kind !== 'sensors' && <g stroke="currentColor" fill="none" opacity=".62" strokeLinecap="round" strokeWidth="1.4">
      <path d="M71 38q3 0 5 3 1-4 5-5m2-7q3 0 4 2 2-3 5-3m-2 13q2 0 3 2 1-3 4-3"/>
    </g>}
    <path opacity=".13" d="M0 108 38 88 64 68 75 71 97 55 133 74 157 47 176 34V115H0Z"/>
    <path opacity=".24" d={mountain?'M0 112 56 94 93 66 124 29 141 49 151 52 176 72V115H0Z':'M0 110 63 81 79 74 86 76 110 62 130 67 157 59 176 49V115H0Z'}/>
    {mountain && <><path d="M124 29 125 48 118 46 99 68 102 58Z" fill="#fff" opacity=".86"/><path d="M124 29 141 49 148 53 160 68 141 57 133 47 135 54Z" opacity=".37"/></>}
    {kind==='drones' && <Aircraft/>}
    {kind==='sensors' && <g transform="translate(119 48)" stroke="currentColor" fill="none" strokeWidth="2" strokeLinecap="round" opacity=".9">
      <path d="M-10 38 0 0 10 38M-6 20l13 9M6 20l-13 9M-4 16h8"/>
      <circle r="2" fill="currentColor"/>
      {[-1,1].map(n=><path key={n} transform={`scale(${n} 1)`} d="M6-6q5 6 0 12m5-18q10 12 0 24m5-29q15 17 0 34"/>)}
    </g>}
    <path opacity=".34" d="M0 108Q30 99 47 94T92 80Q129 67 176 79V115H0Z"/>
    <g opacity=".43"><Pines x={50} y={100} height={23} count={11} step={6}/><Pines x={142} y={82} height={32} count={7} step={6}/></g>
    <path opacity=".44" d="M0 115Q32 109 83 98T133 85L176 70V115Z"/>
    <g opacity=".74"><Pines x={97} y={108} height={28} count={10} step={8}/><Pines x={138} y={105} height={kind==='areas'?55:46} count={5} step={10}/>
      <path d="M29 115Q57 111 88 109T176 88V115Z"/>
    </g>
  </svg>;
}
