// The one label's print window document (the item page's Print barcode). Plain module so a test can print it in real Chrome.

export interface LabelPrintOptions {
  /** Label size in inches; null for "fit to printer" (the label fills whatever paper the printer is set to). */
  widthIn: number | null;
  heightIn: number | null;
  /** CSS @page size: 'letter' for an Avery sheet, the label size for a roll, 'auto' for fit to printer. */
  pageSize: string;
  rotate: boolean;
  /** An Avery sheet: where the first label starts, from the top of the sheet and from its left edge (margins of the label box, so the place does not depend on the print dialog's Margins). */
  topIn?: number;
  sideIn?: number;
}

export function buildLabelPrintHtml({
  widthIn,
  heightIn,
  pageSize,
  rotate,
  topIn = 0,
  sideIn = 0,
}: LabelPrintOptions): string {
  // The label box IS one physical label: sized to the page, overflow clipped,
  // so content can never spill onto the next label. 'auto' fills whatever
  // paper the printer is set to (one page). 'rotate' turns the whole label
  // 90° for rolls that feed the long edge first — the box keeps the page
  // size, the inner content is rotated and its width/height swapped so it
  // still fills the label.
  const known = widthIn !== null && heightIn !== null;
  const boxCss = known ? `width:${widthIn}in;height:${heightIn}in;` : `width:100%;height:100vh;`;
  // The inner is ABSOLUTELY centered on the label (top/left 50% +
  // translate(-50%,-50%)) so it stays centered whether or not it is rotated.
  // When rotating, its width/height are swapped to the box's opposite dims,
  // then rotate(90deg) lands it back filling the label. (The previous flex
  // approach let the pre-rotation box overflow the label and knocked the
  // print off-center — that's the "won't center" bug.)
  const innerDims = known
    ? rotate
      ? `width:${heightIn}in;height:${widthIn}in;`
      : `width:${widthIn}in;height:${heightIn}in;`
    : `width:100%;height:100%;`;
  const innerTransform = `translate(-50%,-50%)${rotate && known ? ' rotate(90deg)' : ''}`;
  const isSmall = known ? Math.min(widthIn!, heightIn!) < 1.4 : false;
  // The viewport meta lays the window out at the width of the screen it
  // opens on: without it a phone laid the 420 x 600 window out 980 css px
  // wide and showed the label zoomed out before the print dialog. Printing
  // does not read it; the @page size and the label box below decide what
  // prints.
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Label</title>
<style>
@page { size: ${pageSize}; margin: 0; }
html,body{margin:0;padding:0;background:#fff;}
.lbl{
  box-sizing:border-box;${boxCss}
  position:relative;overflow:hidden;background:#fff;${topIn > 0 || sideIn > 0 ? `margin:${topIn}in 0 0 ${sideIn}in;` : ''}
  break-after:avoid;page-break-after:avoid;
}
.inner{
  box-sizing:border-box;${innerDims}
  position:absolute;top:50%;left:50%;transform:${innerTransform};
  display:flex;flex-direction:column;align-items:center;justify-content:center;
  gap:1mm;padding:1.5mm;overflow:hidden;text-align:center;
  font-family:system-ui,-apple-system,sans-serif;color:#000;
}
.inner img{max-width:100%;max-height:${isSmall ? '78%' : '68%'};object-fit:contain;}
.nm{font-size:${isSmall ? '8px' : '11px'};font-weight:600;line-height:1.1;
  max-height:20%;overflow:hidden;${isSmall ? 'display:none;' : ''}}
.sk{font-family:ui-monospace,Menlo,monospace;font-size:${isSmall ? '8px' : '10px'};letter-spacing:.5px;}
</style>
</head><body>
<div class="lbl"><div class="inner"><img id="bc" alt="" /><div class="nm" id="t"></div><div class="sk" id="s"></div></div></div>
<script>
(function(){
var p=new URLSearchParams(location.hash.slice(1));
document.getElementById('bc').src=p.get('src')||'';
document.getElementById('t').textContent=p.get('t')||'';
document.getElementById('s').textContent=p.get('s')||'';
document.title=p.get('t')||'Label';
var img=document.getElementById('bc');
function go(){setTimeout(function(){window.print();},250);}
// Wait for the barcode image to decode before printing so it isn't blank.
if(img.complete){window.addEventListener('load',go);}else{img.addEventListener('load',go);img.addEventListener('error',go);}
})();
</script>
</body></html>`;
  return html;
}
