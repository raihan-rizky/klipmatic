// Articulated cast adapted from Doorless Explainer Video (MIT).
// Source revision 54a75ec737d3f184998b5efeff1e823d6253c048, styles/infographics-flat-motion/demo.
// See assets/generation-references/DOORLESS-LICENSE.txt.
export function drawFlatFigure(c, spec, width, height, time, progress) {
  const {sin,cos,PI}=Math, TAU=2*PI;
  const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
  const ink="#0D0C2B", white="#FFFFFF", gold="#FFCE44", shade="#0D0C2B24", light="#FFFFFF24";
  function local(x,y,scale,angle,draw) {
    c.save();
    c.translate(x,y);
    c.rotate(angle);
    c.scale(scale,scale);
    draw();
    c.restore();
  }
  function box(x,y,w,h,color,r=0) {
    c.fillStyle=color;
    if (!r) return c.fillRect(x,y,w,h);
    c.beginPath(); c.roundRect(x,y,w,h,r); c.fill();
  }
  function oval(x,y,rx,ry,color) {
    c.fillStyle=color;
    c.beginPath(); c.ellipse(x,y,rx,ry,0,0,TAU); c.fill();
  }
  function path(d,color,width=0) {
    const p = new Path2D(d);
    if (width) {
      c.strokeStyle=color; c.lineWidth=width; c.stroke(p);
    } else {
      c.fillStyle=color; c.fill(p);
    }
  }
  function line(x,y,u,v,color,width) {
    c.beginPath(); c.moveTo(x,y); c.lineTo(u,v);
    c.strokeStyle=color; c.lineWidth=width; c.stroke();
  }
  // All poses share a head pivot, waistband at 246 and ground plane at 494.
  const cast = {
    broker: {skin:"#FFB28E", blush:"#DE846B", hair:"#17172E", suit:"#23314D", trim:"#374867", tie:"#BB1931", phase:0},
    chair:  {skin:"#B66B4B", blush:"#8E4935", hair:"#1D1C24", suit:"#563942", trim:"#795362", tie:gold, phase:1},
    dean:   {skin:"#F1B693", blush:"#D88B6D", hair:"#77777B", suit:"#423D3F", trim:"#595153", tie:"#38292D", phase:2},
    agent:  {skin:"#935537", blush:"#774026", hair:"#18171E", suit:"#1C2128", trim:"#32383D", tie:"#16161D", phase:3},
    clerk:  {skin:"#FFC1A6", blush:"#DB816D", hair:"#44271E", suit:"#282633", trim:"#3C3949", tie:"#782545", phase:4},
    trader: {skin:"#F6BEA4", blush:"#D88A71", hair:"#221F27", suit:"#452D46", trim:"#61425F", tie:"#A41D42", phase:5},
  };
  function face(a,t,o) {
    const f=a.phase, woman=f===1, grey=f===2, beard=f===3;
    const speaking=o.talk ? (.5+.5*sin(t*22+f))*Math.abs(sin(t*4.8+f)) : 0;
    const blink=clamp((Math.abs(((t+f*.61)%3.1)-1.55)-.016)*22,.06,1);
    const brow=o.worried ? 1 : o.angry ? -.93 : 0;
    const turn=o.turn??1;
    local(0,1+1.8*sin(t*3+f),o.faceScale??1,(o.tilt||0)+.018*sin(t*3+f)+speaking*.04,()=>{
      c.scale((o.look<0?-1:1)*(woman ? .87 : .82),1);
      if(woman) {
        path("M-58 36Q-95 15 -83 -23Q-65 -76 -24 -66Q18 -80 45 -54Q86 -27 68 41L28 16Z",a.hair);
        oval(-25,-59,45,33,a.hair); oval(-37,-61,29,23,light);
      } else box(-55,-52,107,75,a.hair,29);
      oval(51,8,12,14,a.skin);
      path("M-49 -30Q-46 -55 7 -53Q54 -55 54 -21V20Q52 43 28 56Q10 66 -7 57L-36 35Q-49 29 -49 7Z",a.skin);
      path("M-49 -16H-33L-32 9Q-30 41 10 61Q-3 62 -34 38Q-47 30 -49 19Z","#58212921");
      oval(-48,9,13,15,a.skin); oval(-48,10,6,8,a.blush);
      if(woman) {
        path("M-53 5Q-72 -52 -23 -61Q45 -86 62 -20Q34 -15 23 -37Q7 -20 -36 -18L-43 4Z",a.hair);
        path("M-33 -41Q-15 -54 7 -50",light,5);
        oval(-48,23,5,6,"#FFF2CC"); oval(55,22,4,5,"#FFF2CC");
      } else if(grey) {
        path("M-50 5Q-66 -50 -29 -56Q-5 -65 19 -51Q-28 -53 -34 -15L-40 6ZM39 -45Q60 -44 54 -8L48 -24Z",a.hair);
        path("M-49 -23Q-46 -45 -28 -49","#B7B2AC",5);
      } else if(beard) {
        path("M-46 3Q-70 -45 -29 -54Q-10 -91 29 -66Q41 -50 48 -48Q67 -42 56 -24H-32L-38 4Z",a.hair);
        path("M-35 -34Q-4 -38 18 -35 M-12 -52Q-6 -69 16 -59",light,5);
        path("M-9 48Q6 54 23 46L19 63L8 69L-4 63Z",a.hair);
      } else if(f===4) {
        path("M-46 3L-58 -41L-66 -53L-47 -52Q-24 -68 59 -69L43 -53L60 -55Q58 -35 34 -32L-30 -27L-37 4Z",a.hair);
        path("M-37 -45L25 -55",light,4);
      } else if(f===5) {
        path("M-49 4Q-62 -27 -47 -47Q-57 -51 -59 -65Q15 -61 33 -64Q59 -61 53 -25L-23 -29L-36 4Z",a.hair);
        path("M-36 -47L23 -45",light,5);
      } else {
        path("M-45 5Q-54 -11 -50 -31Q-63 -38 -66 -57Q-44 -46 -5 -60Q27 -71 44 -54Q58 -50 54 -27Q34 -25 26 -36Q7 -24 -33 -26L-38 4Z",a.hair);
        path("M-40 -44Q-17 -41 10 -52Q24 -55 33 -49",light,5);
      }
      // Eye-line and nose cross the centre of the face during a turn.
      c.translate(11*(turn-1),0);
      for(const x of [-9,34]) {
        const s=x<0?-1:1;
        const lift=brow*s*6+sin(t*4+f);
        path(`M${x-11} ${-10-lift}Q${x} ${-14-2*speaking} ${x+9} ${-10+lift}`,a.hair,4.4);
        oval(x+turn*1.8,3,4,4.6*blink,ink);
        if(woman) line(x+s*2,2,x+s*7,-1,ink,2.5);
      }
      path(`M13 3l${7*turn} 12l${-8*turn} 1`,a.blush,2.6);
      if(grey || beard || f===4) {
        const glass=f===4;
        for(const x of [-10,35]) {
          box(x-19,-7,37,24,glass?"#171922":"#C9DCF426",8);
          c.beginPath(); c.roundRect(x-19,-7,37,24,8); c.strokeStyle="#201D29"; c.lineWidth=4; c.stroke();
          if(glass) path(`M${x-8} 12l11 -14m-2 14l9 -12`,"#667386",3);
        }
        line(8,1,16,1,ink,4); line(-29,-1,-44,-3,ink,4);
      }
      if(speaking>.09 || o.smile) {
        local(13,34,1,0,()=>{
          c.scale(1,.6+speaking);
          path("M-16 -5H16Q15 11 0 11Q-13 10 -16 -5Z","#541F32");
          path("M-14 -5H14L12 1H-11Z",white);
          if(speaking>.4) oval(1,7,7,3,"#F5756F");
        });
      } else path(brow?"M3 36Q14 28 25 35":"M2 32Q13 40 25 30","#6B302B",3);
      if(beard) path("M-7 29Q-4 20 12 22Q26 19 33 29Z",a.hair);
    });
  }

  function legs(a,knee) {
    const cloth=a.phase===3?"#39383B":a.phase===5?"#2D2230":a.suit;
    oval(-5,493,105,11,"#17203824");
    box(-42,234,84,37,cloth,15);
    for(const s of [-1,1]) {
      const x=s*33, bend=x+knee, foot=x*1.08+knee*.25;
      line(x,239,bend,350,cloth,59);
      line(bend,350,foot,455,cloth,56);
      path(`M${x-14} 246L${bend-16} 350L${foot-16} 465`,shade,10);
      line(bend+14,371,foot+14,435,"#FFFFFF0C",6);
      local(foot,0,1,0,()=>{
        c.scale(s,1);
        path("M-26 460H26L37 467Q65 473 64 490H-28Z","#20202A");
        box(-29,487,94,7,"#161722",3);
        path("M35 472L48 478",light,4);
      });
    }
  }

  function jacket(a) {
    const woman=a.phase===1, bow=a.phase===0;
    box(-17,38,35,61,a.skin,8);
    path("M-17 49L18 50V71L-17 62Z",shade);
    path("M-16 70L-57 84Q-71 88 -69 112L-59 193L-65 259H-7L1 238L10 259H65L60 190L70 111Q71 88 57 84L16 70Z",a.suit);
    path("M-28 76L0 86L27 74L16 209H-15Z",bow?"#FAE6BB":"#EDECF2");
    if(bow) {
      path("M0 89L-25 79V108L0 96L25 108V79Z",a.tie); oval(0,93,7,9,"#E44147");
      for(const y of [126,151,176,199]) oval(0,y,3,3,"#C58E34");
    } else if(!woman) {
      path("M-10 92L0 83L10 92L6 103L10 191L0 204L-10 191L-5 103Z",a.tie);
    } else path("M-17 89Q-1 142 17 89","#DEA34D",3);
    for(const s of [-1,1]) {
      local(0,0,1,0,()=>{
        c.scale(s,1);
        path(bow?"M18 66L0 83L17 86L29 76Z":"M18 66L0 83L16 101L29 76Z",white);
        path("M21 71L46 84L36 102L48 111L13 195Z",a.trim);
        path("M24 211H54V218H24Z",a.trim);
        path("M54 126L60 190L55 232",shade,4);
      });
    }
    if(a.phase===0||a.phase===4) path("M29 143L37 134L44 141L49 137L53 143Z",white);
    line(28,145,54,145,a.trim,4);
    if(woman) oval(0,115,6,6,"#FFDA81");
    else if(!bow) oval(0,223,3.5,3.5,light);
  }

  // An explicit elbow lets a foreground arm cross the chest without a joint flip.
  function sleeve(a,s,[x,y,pose,bend]) {
    const shoulder = {x:51*s, y:105};
    const dx = x-shoulder.x, dy = y-shoulder.y, length = Math.max(.001,Math.hypot(dx,dy));
    const away = (dx*s>22 ? -1 : 1)*s, reach = Math.min(71,Math.sqrt(Math.max(0,89*89-length*length/4)));
    const elbow = bend ? {x:bend[0],y:bend[1]} : {
      x:(shoulder.x+x)/2+away*dy/length*reach, y:(shoulder.y+y)/2-away*dx/length*reach
    };
    const foreLength = Math.max(.001,Math.hypot(x-elbow.x,y-elbow.y));
    const fore = {x:(x-elbow.x)/foreLength,y:(y-elbow.y)/foreLength};
    line(shoulder.x,shoulder.y,elbow.x,elbow.y,a.suit,39);
    line(shoulder.x,shoulder.y,elbow.x,elbow.y,shade,39);
    line(elbow.x,elbow.y,x,y,a.suit,38);
    for(const [start,end] of [[4,25],[33,41]]) {
      if(foreLength>end+21)
        line(elbow.x+fore.x*start-3,elbow.y+fore.y*start-4,elbow.x+fore.x*end-3,elbow.y+fore.y*end-4,light,5);
    }
    local(x,y,1,Math.atan2(fore.y,fore.x),()=>{
      box(-27,-16,15,32,white,3);
      for(const dx of [-35,-44]) oval(dx,10,2,2,light);
    });
  }
  function hand(a,s,[x,y,pose],r) {
    local(x,y,r/30,0,()=>{
      c.scale(s,1);
      if(pose==="point") line(4*s,-9,51*s,-25,a.skin,14);
      if(pose==="palm") {
        path("M-24 -7Q-20 -20 -5 -13L1 -22Q9 -29 15 -20L14 -10L37 -13Q54 -11 43 3Q23 24 1 20Q-22 17 -24 -7Z",a.skin);
        return;
      }
      oval(0,0,31,31,a.skin);
      path("M-28 12Q-10 28 13 22Q27 18 30 6Q26 30 1 31Q-21 31 -28 12Z","#68322D18");
    });
  }
  function person(name,x,y,scale,t,o={}) {
    const a=cast[name];
    const breath=sin(3*t+a.phase)*1.9;
    const arms=[o.left||[-71,257],o.right||[71,257]];
    local(x,y,scale,0,()=>{
      if(!o.bust) legs(a,o.knee??0);
      const lean=o.lean||0;
      local(241*sin(lean),breath+241*(1-cos(lean)),1,lean,()=>{
        if(a.phase===1) {
          oval(-3,6,70,73,a.hair);
          oval(-43,41,38,45,a.hair); oval(42,44,33,44,a.hair);
        }
        jacket(a);
        face(a,t,o);
        arms.forEach((pos,i)=>sleeve(a,2*i-1,pos));
        o.prop?.(a);
        arms.forEach((pos,i)=>hand(a,2*i-1,pos,o.radius??32));
      });
    });
  }
  const bust = spec.crop === "bust";
  const scale = Math.min(width/365, height/(bust ? 370 : 600));
  const beat = Math.sin(PI*clamp(progress*1.3,0,1));
  const accent = Math.sin(time*3.4)*6;
  const options = {bust, talk:spec.gesture==="explain", look:1, lean:-.035*beat,
    left:[-77,232+accent], right:[80,225-accent], knee:4*beat};
  switch(spec.gesture) {
    case "point": options.right=[85+69*beat,95-83*beat,"point"]; break;
    case "offer": options.right=[90+54*beat,194-71*beat,"palm"]; break;
    case "receive": options.left=[-91-34*beat,155-30*beat,"palm"]; options.right=[58,174-31*beat,"palm"]; break;
    case "explain": options.right=[96+26*beat,92+24*Math.sin(time*3),"palm"]; options.left=[-70,185+17*beat]; break;
    case "celebrate": options.left=[-101,128-146*beat]; options.right=[101,128-153*beat]; options.smile=true; break;
    case "listen": options.tilt=.045*Math.sin(time*2); options.right=[33,170]; break;
  }
  c.save();
  c.beginPath(); c.rect(0,0,width,height); c.clip();
  c.lineCap="round"; c.lineJoin="round";
  c.translate(width/2,(height-(bust?370:600)*scale)/2+93*scale);
  c.scale(spec.facing==="left"?-scale:scale,scale);
  person(spec.actor,0,0,1,time,options);
  c.restore();
}
