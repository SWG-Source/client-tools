// Deterministic, synthetic objects. Never connect this fixture to a live server.
export const first = '-9007199254740997';
export const second = '9007199254740999';
export const terminal = '101';
export const prop = '102';
export const wall = '103';

export const assets = {
  template: value=>value, object:value=>value, character:value=>value,
};

export function encounter() {
  const create = (id,template,z)=>({ type:'object', present:true, id, template,
    rotation:[0,0,0,1], position:[0,0,z] });
  const guard = 'object/mobile/shared_station_guard.iff';
  return [
    { type:'details', id:first, fields:{customName:'Tali'} },
    create(first,guard,3),
    create(second,guard,5),
    { type:'details', id:second, fields:{customName:'Pax'} },
    create(terminal,'object/tangible/terminal/shared_bank.iff',6),
    create(prop,'object/static/shared_box.iff',2),
    create(wall,'object/static/shared_wall.iff',1),
    ...[first,second,terminal,prop,wall].map(id=>({ type:'baselines',id })),
    { type:'motion', id:first, position:[1,0,3], sequence:4 },
    { type:'object', id:first, present:false },
  ];
}
