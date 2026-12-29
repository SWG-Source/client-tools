// A finite local wardrobe. Register model keys here, so no browser request
// can provide an object template, mesh path or customization to the worker.
export function previewInventory(assets) {
  const garment=(kind,number,dye)=>({
    template:'object/tangible/wearables/'+kind+'/shared_'+kind+'_s'+number+'.iff',
    values:dye!=null?{2:dye}:undefined,
  });
  const pants=garment('pants','21'), boots=garment('boots','03');
  const outfits={};
  for (const [key,jacket] of Object.entries({suit:garment('jacket','11',137),
    formal:garment('jacket','03',34),vest:garment('jacket','06',79),none:null})) {
    outfits[key]=assets?.character?.('object/creature/player/shared_twilek_female.iff',
      [jacket,pants,boots].filter(Boolean),{20:230,48:230});
  }
  const item=(key,name,kind,description,extra)=>({key,name,kind,description,parent:'bag',volume:1,...extra});
  const jacket=(key,name,description,condition,location)=>item(key,name,'Jacket',description,
    {parent:location,slots:['chest2'],condition,limit:1000,changeable:true});
  return {
    outfits,revision:0,bag:{capacity:80},
    status:{level:7,posture:'Upright',active:[],cash:1275,bank:8200,pools:[
      {name:'Health',current:1140,maximum:1200},{name:'Action',current:736,maximum:900},
      {name:'Mind',current:840,maximum:840}]},
    items:[
      jacket('formal','Long Formal Jacket','A long jacket with a fitted waist and flared hem. It replaces the jacket you are wearing.',912,'bag'),
      item('pack','Field Pack','Container','A small pack with room for four items.',{container:true,capacity:4}),
      item('ration','Travel Ration','Supplies','Sealed provisions for the shuttle journey. Split the stack to share provisions between bags.',{quantity:8,stack:'ration'}),
      item('log','Transit Datacard','Data','A recorded message from the east checkpoint.',{message:'East platform · Take the lift beyond Hall 8. Have your visitor pass ready for inspection.'}),
      item('wire','Copper Filament','Materials','Fine copper wire on a compact spool.',{quantity:16,stack:'wire'}),
      jacket('vest','Vested Jacket','A short, lightweight layer for warm climates.',735,'pack'),
      item('kit','Supply Pouch','Container','A zippered pouch for small supplies.',{parent:'pack',container:true,capacity:2}),
      item('spare','Travel Ration','Supplies','Sealed provisions for the shuttle journey.',{parent:'kit',quantity:3,stack:'ration'}),
      jacket('suit','Suit Jacket','Your original tailored brown jacket.',980,'worn'),
      item('pants','Paramilitary Camos','Legwear','Field trousers worn with the standard preview outfit.',{parent:'worn',slots:['pants1'],condition:875,limit:1000}),
      item('boots','Wrapped Boots','Footwear','Reinforced travel boots wrapped at the ankle.',{parent:'worn',slots:['shoes'],condition:940,limit:1000}),
    ],
  };
}
