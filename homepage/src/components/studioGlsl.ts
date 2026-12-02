// Shared mirror-chrome environment. Dark flags separate narrow, bright softboxes;
// the metal itself is neutral, with colour coming only from reflected light.
export const STUDIO_GLSL = `
float strip(vec3 r, vec3 a, vec3 b, float w){ return smoothstep(w, w*.22, abs(dot(r, normalize(b)))) * smoothstep(.05, .45, dot(r, normalize(a))); }
vec3 studio(vec3 r){
  vec3 c = mix(vec3(.007,.009,.016), vec3(.24,.28,.34), smoothstep(-.6,.95,r.y));
  c += vec3(2.8,2.9,3.1)*smoothstep(.72,.91,dot(r,normalize(vec3(-.5,.72,.48))));
  c += vec3(5.5,5.6,5.8)*strip(r,vec3(-.34,.46,.82),vec3(.12,1.,-.32),.045);
  c += vec3(3.4,3.6,3.9)*strip(r,vec3(.6,.12,.8),vec3(.35,1.,-.24),.085);
  c += vec3(2.6,2.7,3.)*strip(r,vec3(-.6,-.4,.7),vec3(.30,1.,.28),.035);
  c += vec3(.8,.9,1.1)*strip(r,vec3(-.9,.1,.42),vec3(.12,1.,.3),.14);
  c *= 1.-.88*exp(-pow((r.y-.04)/.09,2.));
  c += vec3(.16,.06,.48)*strip(r,vec3(.35,-.65,.68),vec3(.4,1.,.1),.10);
  c += vec3(.04,.30,.42)*strip(r,vec3(-.85,-.2,.48),vec3(-.25,1.,.1),.055);
  // Smaller reflected studio ribbons add detail without surface roughness.
  float ribbons = pow(.5+.5*sin(r.y*31.+r.x*9.+sin(r.z*12.)),14.);
  c += vec3(.45,.50,.62)*ribbons*smoothstep(-.4,.8,r.z);
  return c;
}
vec3 tone(vec3 x){
  x *= .72;
  return pow(clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.),vec3(.4545));
}
`;
