/* Pilas de monedas con brote (imagen del folleto de Arellano Larragoiti). */
window.Jardin=(function(){
  function pila(w,n,ch,k,on){ // w ancho, n monedas, ch alto de moneda, k tamaño del brote (0 = sin brote)
    var cw=Math.min(w*0.9,58), cx=w/2, br=k?Math.min(w*1.15,66)*k:0, m=k?ch*1.1:0, H=n*ch+m+br+4, s='', i;
    for(i=0;i<n;i++){
      var y=H-(i+1)*ch, dx=((i*7)%5-2)*cw*0.012, x=cx-cw/2+dx;
      s+='<rect x="'+x.toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+cw.toFixed(1)+'" height="'+(ch-0.8).toFixed(1)+'" rx="'+(ch*0.38).toFixed(1)+'" fill="url(#oro)"/>'+
         '<rect x="'+(x+cw*0.05).toFixed(1)+'" y="'+(y+ch*0.24).toFixed(1)+'" width="'+(cw*0.9).toFixed(1)+'" height="'+(ch*0.42).toFixed(1)+'" fill="url(#canto)" opacity=".5"/>';
    }
    if(k){
      var t=H-n*ch, a=br;
      s+='<path d="M'+(cx-cw*0.4)+' '+t+' Q'+(cx-cw*0.2)+' '+(t-m*1.5)+' '+cx+' '+(t-m*1.3)+' T'+(cx+cw*0.4)+' '+t+'Z" fill="#4A2416"/>';
      var b=t-m*0.9, top=b-a*0.5;
      s+='<path d="M'+cx+' '+b+' Q'+(cx+a*0.04)+' '+(b-a*0.25)+' '+cx+' '+top+'" stroke="#5F7F22" stroke-width="'+Math.max(1.6,a*0.05)+'" fill="none"/>';
      function hoja(d,l,c){return '<path d="M'+cx+' '+top+' C'+(cx+d*a*0.06)+' '+(top-l*0.55)+' '+(cx+d*a*0.3)+' '+(top-l*0.75)+' '+(cx+d*a*0.42)+' '+(top-l)+' C'+(cx+d*a*0.5)+' '+(top-l*0.45)+' '+(cx+d*a*0.3)+' '+(top-l*0.02)+' '+cx+' '+top+'Z" fill="'+c+'"/>';}
      s+=hoja(-1,a*0.4,'#7FA32E')+hoja(1,a*0.48,'#5F8A1F');
    }
    return '<svg width="'+w+'" height="'+H.toFixed(0)+'" viewBox="0 0 '+w+' '+H.toFixed(0)+'" aria-hidden="true">'+s+'</svg>';
  }
  var defs='<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="oro"><stop offset="0" stop-color="#A86F12"/><stop offset=".22" stop-color="#F3CF63"/><stop offset=".45" stop-color="#FFEDA8"/><stop offset=".7" stop-color="#DDA32F"/><stop offset="1" stop-color="#8E5A0C"/></linearGradient><pattern id="canto" width="3" height="4" patternUnits="userSpaceOnUse"><rect width="1.1" height="4" fill="#8E5A0C"/></pattern></defs></svg>';
  document.body.insertAdjacentHTML('afterbegin',defs);
  return {pila:pila};
})();
