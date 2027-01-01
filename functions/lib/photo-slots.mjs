// Photo presentation only. Existing photo visibility/readiness rules remain authoritative.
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
  const angles={},angleIds=new Set();
  for(const role of roles){
    const slot=rows.find(s=>s.role===role);
    const photo=slot&&byId.get(id(slot.photo_id));
    if(photo&&!primary(photo)&&colorKey(referenceColor)&&colorKey(photo.color)===colorKey(referenceColor)&&!angleIds.has(id(photo.id))){
      angles[role.toLowerCase()]=photo.id;angleIds.add(id(photo.id));
    }
  }
  const main=[],used=new Set(angleIds);
  for(const color of colors){
    const key=colorKey(color);
    const matches=i=>key&&colorKey(i.color)===key&&!angleIds.has(id(i.id));
    const slot=rows.find(s=>s.role==='MAIN'&&s.color_key===key);
    const override=slot&&byId.get(id(slot.photo_id));
    const photo=override&&matches(override)?override:list.find(matches);
    main.push({color,id:photo?.id??null});
    if(photo)used.add(id(photo.id));
  }
  const keys=new Set(list.filter(i=>used.has(id(i.id))&&i.object_key).map(i=>i.object_key));
  const other=[];
  for(const i of list){
    if(used.has(id(i.id))||(i.object_key&&keys.has(i.object_key)))continue;
    if(i.object_key)keys.add(i.object_key);
    other.push(i.id);
  }
  return {main,angles,other,reference_color:Object.keys(angles).length?referenceColor:null};
}
