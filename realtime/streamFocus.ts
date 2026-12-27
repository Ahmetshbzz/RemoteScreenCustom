type Rect = {left:number;top:number;width:number;height:number};

// The video is object-fit:contain. Intersect its actual content (not the
// letterbox) with the scrollport and round outward, including at screen edges.
export function visibleRegion(image:Rect|null, viewport:Rect):number[]|false {
  if(!image || !(image.width>0 && image.height>0 && viewport.width>0 && viewport.height>0))return false;
  const x=Math.max(0,Math.floor(1000*(viewport.left-image.left)/image.width));
  const y=Math.max(0,Math.floor(1000*(viewport.top-image.top)/image.height));
  const r=Math.min(1000,Math.ceil(1000*(viewport.left+viewport.width-image.left)/image.width));
  const b=Math.min(1000,Math.ceil(1000*(viewport.top+viewport.height-image.top)/image.height));
  if(!(r>x && b>y) || (r-x)*(b-y)>700000)return false;
  return [x,y,r,b];
}
