import { buildCss } from "./css"
import type { PageDoc } from "./schema"
import type { RenderMode } from "./server"
import { CSS_RULES } from "../site"

/**
 * Settles animations for the publishing checks (staff-only `?ve=check` renders): reports "reduced motion" to the
 * page's animation code (both sites already honour it), treats every scroll-reveal as already in view, and zeroes
 * CSS transitions, so the checks measure each element in its finished state. Runs before the page's own scripts.
 */
const SETTLE_SCRIPT = `(function(){try{
var real=window.matchMedia.bind(window);
window.matchMedia=function(q){
  if(typeof q==="string"&&q.indexOf("prefers-reduced-motion")>=0){
    var m=q.indexOf("no-preference")>=0?false:real(q.replace(/\\(prefers-reduced-motion:\\s*reduce\\)\\s*(and)?/g,"").trim()||"all").matches;
    return {matches:m,media:q,onchange:null,addListener:function(){},removeListener:function(){},addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){return false}};
  }
  return real(q);
};
window.IntersectionObserver=function(cb){this.cb=cb};
window.IntersectionObserver.prototype.observe=function(el){var cb=this.cb,self=this;setTimeout(function(){var r=el.getBoundingClientRect();cb([{target:el,isIntersecting:true,intersectionRatio:1,boundingClientRect:r,intersectionRect:r,rootBounds:null,time:0}],self)},0)};
window.IntersectionObserver.prototype.unobserve=function(){};
window.IntersectionObserver.prototype.disconnect=function(){};
window.IntersectionObserver.prototype.takeRecords=function(){return []};
document.documentElement.setAttribute("data-ve-check","");
}catch(e){}})();`
const SETTLE_CSS =
  "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important;scroll-behavior:auto!important}"

/**
 * The page's edit styles: published for visitors, the draft for signed-in staff in edit/preview/check modes.
 * In edit modes the style element is always present so the editor can replace its contents live.
 */
export function VeStyles({ doc, editing = false, mode, id = "ve-styles" }: { doc: PageDoc | null; editing?: boolean; mode?: RenderMode; id?: string }) {
  const css = buildCss(doc, CSS_RULES)
  const checking = mode === "check-draft" || mode === "check-live" || mode === "check-base"
  return (
    <>
      {checking ? <script dangerouslySetInnerHTML={{ __html: SETTLE_SCRIPT }} /> : null}
      {checking ? <style data-ve-settle="" dangerouslySetInnerHTML={{ __html: SETTLE_CSS }} /> : null}
      {/* Safe to inline: every value in `css` comes from validated, allow-listed document fields. */}
      {css || editing ? <style id={id} data-ve-editing={editing ? "true" : undefined} dangerouslySetInnerHTML={{ __html: css }} /> : null}
    </>
  )
}
