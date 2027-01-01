// PHOTO-11B exploratory presentation logic; visibility remains caller-authoritative.
const colorKey=value=>String(value??'').trim().toLowerCase();
const id=value=>String(value);
const primary=i=>i.is_primary===1||i.is_primary===true;
const roles=['FRONT','SIDE','REAR'];
const order=(a,b)=>Number(primary(b))-Number(primary(a))||Number(a.display_order)-Number(b.display_order)||Number(a.id)-Number(b.id);
export async function hasPhotoSlots(db){
  return !!(await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='chaynova_photo_slots'").first());
}
export function photoViews({productId,colors,visibleImages,assignments=[],referenceColor=null}){
  const list=visibleImages.filter(i=>id(i.product_id)===id(productId)&&!i.deletion_pending).sort(order);
  const byId=new Map(list.map(i=>[id(i.id),i]));
  const rows=assignments.filter(s=>id(s.product_id)===id(productId));
  const assignedIds=new Set(rows.map(s=>id(s.photo_id)));
  const angles={},angleIds=new Set();
  for(const role of roles){
    const slot=rows.find(s=>s.role===role);
    const photo=slot&&byId.get(id(slot.photo_id));
    if(photo&&!primary(photo)&&!angleIds.has(id(photo.id))){
      angles[role.toLowerCase()]=photo.id;angleIds.add(id(photo.id));
    }
  }
  const main=[];
  for(const color of colors){
    const key=colorKey(color);
    const matches=i=>key&&colorKey(i.color)===key&&!angleIds.has(id(i.id));
    const slot=rows.find(s=>s.role==='MAIN'&&s.color_key===key);
    const override=slot&&byId.get(id(slot.photo_id));
    const photo=list.find(i=>primary(i)&&matches(i))||(override&&matches(override)?override:list.find(matches));
    main.push({color,id:photo?.id??null,display_order:0});
  }
  // Legacy non-primary, unassigned records remain in the gallery even if
  // currently used as an automatic per-color Main fallback. Explicit
  // assignments and legacy default primaries remain out of the gallery.
  const excluded=new Set(list.filter(i=>primary(i)||assignedIds.has(id(i.id))).map(i=>i.object_key).filter(Boolean));
  const other=[];
  for(const i of [...list].sort((a,b)=>Math.max(1,Number(a.display_order))-Math.max(1,Number(b.display_order))||Number(a.id)-Number(b.id))){
    if(primary(i)||assignedIds.has(id(i.id))||(i.object_key&&excluded.has(i.object_key)))continue;
    if(i.object_key)excluded.add(i.object_key);
    other.push(i.id);
  }
  // The angle image's actual color is supplied with that photo by the API.
  // Keep the legacy result shape for existing clients, but no shared color is asserted.
  return {main,angles,other,reference_color:null};
}
