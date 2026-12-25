import { BufferAttribute, Color, CylinderGeometry, Group, Mesh, MeshLambertMaterial, Quaternion, SphereGeometry, TorusGeometry, type BufferGeometry } from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

type Pose = 'work' | 'idle' | 'walk' | 'away' | 'wave' | 'wait' | 'lift' | 'sit' | 'drink' | 'talk'
const uniforms = [
  '#344561', '#4c7cbd', '#d56f70', '#8d72ad', '#428778', '#386d91',
  '#d77940', '#3795a6', '#c37092', '#895847', '#689054', '#666eb1',
]
const lemon = '#ffdd68', orange = '#ff9951', ink = '#242737', cream = '#fffcf4'
const sides = [-1, 1]

export function uniformColor(style: number): string {
  return uniforms[style % uniforms.length]
}

// Each moving assembly is one vertex-coloured mesh, including all of its trim.
class Assembly {
  private parts: BufferGeometry[] = []

  private add(geometry: BufferGeometry, tint: string, x: number, y: number, z: number) {
    const color = new Color(tint)
    const colors = new Float32Array(geometry.attributes.position.count * 3)
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i)
    geometry.setAttribute('color', new BufferAttribute(colors, 3))
    this.parts.push(geometry.translate(x, y, z))
  }

  oval(tint: string, x: number, y: number, z: number, rx: number, ry: number, rz: number, tilt = 0, segments = 10) {
    const ball = new SphereGeometry(1, segments, Math.ceil(segments * .65))
    this.add(ball.scale(rx, ry, rz).rotateZ(tilt), tint, x, y, z)
  }

  ring(tint: string, x: number, y: number, z: number, radius: number, thickness: number, arc = Math.PI * 2) {
    this.add(new TorusGeometry(radius, thickness, 6, 20, arc), tint, x, y, z)
  }

  mesh(material: MeshLambertMaterial) {
    const geometry = mergeGeometries(this.parts)
    if (!geometry) throw new Error('Incompatible office worker geometry')
    return new Mesh(geometry, material)
  }
}

function headwear(face: Assembly, look: number, coat: string) {
  switch (look) {
    case 0: // A little swept crest
      face.oval('#fabe47', -.06, .37, .04, .07, .135, .073, .77)
      face.oval(lemon, .058, .37, .08, .063, .115, .07, -.53)
      return
    case 1: // Over-ear headphones
      face.ring(ink, 0, -.025, 0, .426, .041, Math.PI)
      for (const side of sides) {
        face.oval(ink, side * .397, -.025, 0, .082, .168, .157)
        face.oval(coat, side * .451, -.025, 0, .068, .144, .139)
        face.oval('#c0e5ed', side * .506, -.025, 0, .017, .066, .06)
      }
      return
    case 2: // Knitted pompom hat
      face.oval(coat, 0, .238, -.018, .39, .214, .387, 0, 16)
      face.oval(cream, 0, .198, -.012, .41, .075, .409, 0, 16)
      face.oval(cream, 0, .474, -.05, .098, .097, .098)
      return
    case 3: // Beret
      face.oval('#5f4e7d', 0, .212, -.012, .389, .1, .386, 0, 16)
      face.oval(coat, -.048, .286, -.04, .433, .156, .404, .23, 16)
      face.oval('#5f4e7d', -.065, .434, -.03, .037, .055, .035, .25)
      return
    case 4: // Round spectacles and a pencil behind one ear
      for (const side of sides) {
        face.ring(ink, side * .157, .025, .41, .114, .02)
        face.oval(ink, side * .293, .025, .285, .028, .018, .145)
      }
      face.oval(ink, 0, .025, .414, .068, .018, .018)
      face.oval(coat, -.39, .125, .026, .034, .245, .035, .16)
      face.oval('#ff6868', -.43, .353, .026, .036, .051, .036, .16)
      return
    case 5: // Baseball cap
      face.oval(coat, 0, .21, -.023, .404, .237, .403, 0, 16)
      face.oval(coat, 0, .185, .32, .345, .037, .25, 0, 16)
      face.oval(cream, 0, .309, .335, .07, .073, .027)
      face.oval(cream, 0, .445, -.023, .05, .025, .05)
      return
    case 6: // Hard hat
      face.oval(coat, 0, .211, -.025, .412, .255, .41, 0, 16)
      face.oval('#ffad5d', 0, .176, .025, .461, .046, .485, 0, 16)
      face.oval('#ffad5d', 0, .265, -.02, .08, .235, .39)
      return
    case 7: // Aviator goggles
      face.oval(coat, 0, .19, -.01, .416, .065, .409, 0, 16)
      for (const side of sides) {
        face.oval('#244566', side * .15, .225, .302, .14, .13, .08)
        face.oval('#8ed6e4', side * .15, .232, .33, .111, .097, .067)
        face.oval(cream, side * .15 - .03, .264, .392, .022, .033, .01, -.45)
      }
      return
    case 8: // Bow
      for (const side of sides) face.oval(coat, -.166 + side * .117, .342, .12, .125, .134, .073, side * .51)
      face.oval('#ff91ae', -.166, .342, .161, .074, .082, .065)
      return
    case 9: // Straw boater
      face.oval('#eeb570', 0, .277, -.025, .373, .17, .371, 0, 16)
      face.oval(coat, 0, .23, -.025, .393, .077, .389, 0, 16)
      face.oval('#ffdc94', 0, .195, -.025, .503, .036, .501, 0, 18)
      return
    case 10: // Sprout
      face.oval('#2e7543', 0, .407, 0, .022, .096, .022)
      for (const side of sides) face.oval(side < 0 ? coat : '#94c074', side * .104, .467, 0, .144, .056, .091, side * .43)
      return
    case 11: // Radar headset
      for (const side of sides) {
        face.oval(coat, side * .38, .018, 0, .089, .138, .134)
        face.oval(coat, side * .394, .192, 0, .023, .187, .025, -side * .154)
        face.oval('#ff6d93', side * .421, .361, 0, .075, .075, .075)
      }
  }
}

export function createWorker(style: number) {
  const coat = uniformColor(style)
  const look = style % uniforms.length
  const material = new MeshLambertMaterial({ vertexColors: true })
  const root = new Group(), body = new Group()
  root.add(body)
  const torso = new Assembly()
  torso.oval(coat, 0, 0, 0, .344, .337, .319, 0, 16)
  torso.oval(lemon, 0, -.078, -.284, .117, .086, .15)
  if (look === 0) {
    torso.oval(cream, 0, .093, .266, .127, .195, .069)
    torso.oval('#bd4855', 0, .049, .331, .046, .121, .022)
    torso.oval('#e2706f', 0, .165, .312, .05, .046, .041)
  } else {
    torso.oval(cream, 0, .182, 0, .306, .093, .287, 0, 14)
    torso.oval(cream, .131, .035, .29, .048, .047, .017)
  }
  const trunk = torso.mesh(material)
  body.add(trunk)

  const face = new Assembly(), gaze = new Assembly()
  face.oval(lemon, 0, 0, 0, .417, .373, .407, 0, 20)
  face.oval('#d66638', 0, -.106, .406, .115, .048, .104)
  face.oval(orange, 0, -.067, .414, .142, .056, .126, 0, 14)
  for (const s of sides) {
    face.oval('#ff9f77', s * .264, -.069, .299, .061, .032, .023)
    gaze.oval(ink, s * .157, 0, .369, .052, .065, .044)
    gaze.oval('#ffffff', s * .157 - .013, .019, .409, .017, .02, .011)
  }
  headwear(face, look, coat)
  const head = face.mesh(material), eyes = gaze.mesh(material)
  eyes.position.y = .025
  head.add(eyes)
  trunk.add(head)

  const sleeve = new Assembly(), shoe = new Assembly()
  sleeve.oval(coat, 0, -.073, 0, .124, .178, .138)
  sleeve.oval(lemon, 0, -.274, 0, .098, .189, .12)
  shoe.oval(orange, 0, .184, 0, .061, .156, .062)
  shoe.oval(orange, 0, .069, .066, .12, .069, .182)
  const wing = sleeve.mesh(material), foot = shoe.mesh(material)
  const wings = [wing, wing.clone()], feet = [foot, foot.clone()]
  trunk.add(...wings)
  body.add(...feet)

  const previousArm = new Quaternion()
  let previousTime = 0, gestureStart = 0, sitting = 0
  let previousMode: Pose = 'idle'
  let cup: Mesh | undefined
  function pose(timeSeconds: number, mode: Pose, phase: number, steps = 0) {
    const walking = mode === 'walk', working = mode === 'work', asleep = mode === 'away'
    const talking = mode === 'talk', drinking = mode === 'drink', lifted = mode === 'lift'
    if (mode !== previousMode) gestureStart = timeSeconds
    const elapsed = timeSeconds - gestureStart, dt = timeSeconds - previousTime
    // The first frame and reduced-motion snapshots go straight to the final pose.
    const ease = !previousTime || dt <= 0 ? 1 : 1 - Math.exp(-dt * 17)
    previousMode = mode
    previousTime = timeSeconds
    sitting += (Number(working || mode === 'sit') - sitting) * ease
    const t = timeSeconds + phase
    const stride = walking ? Math.sin(steps) : 0, lift = walking ? Math.cos(steps) : 0
    const breath = Math.sin(t * (asleep ? 1.4 : 2.7))
    const swing = lifted ? Math.sin(5.6 * t) : 0
    const nod = working ? .065 * Math.sin(8 * t) : talking ? .102 * Math.sin(6 * t) : .037 * breath
    const sip = drinking ? Math.max(0, Math.min(1, -1.6 * Math.cos(elapsed * 2.4))) : 0
    // Turn clear of the taps before tilting the cup.
    body.rotation.y += (1.98 * sip - body.rotation.y) * ease
    trunk.position.set(.038 * stride, .54 + (working ? .187 : .245) * sitting + .014 * breath + .044 * stride ** 2, .052 * sitting)
    trunk.rotation.z = .085 * stride + .09 * swing
    head.position.set(0, .573 - .069 * sitting + .009 * breath, .049 * sitting)
    head.rotation.set((asleep ? .27 : working ? .104 : drinking ? .16 - .225 * sip : -.155) + nod,
      Math.sin(1.43 * t) * (working || walking || drinking ? .08 : .27) - (working ? .14 : 0),
      (mode === 'wait' ? -.2 : 0) + .043 * Math.sin(1.75 * t) - .11 * swing)
    const blink = Math.max(0, (Math.cos(t * 1.85) - .987) / .013)
    eyes.scale.y = asleep ? .116 : 1 - .91 * blink

    if (drinking) {
      if (!cup) {
        cup = new Mesh(new CylinderGeometry(.109, .076, .205, 12), new MeshLambertMaterial({ color: cream }))
        trunk.add(cup)
      }
      cup.position.set(.135 - .088 * sip, .176 + .254 * sip, .496 + .078 * sip)
      cup.rotation.x = -.54 * sip
    }
    if (cup) cup.visible = drinking

    for (let i = 0; i < 2; i++) {
      const s = sides[i], arm = wings[i], leg = feet[i]
      previousArm.copy(arm.quaternion)
      arm.position.set(s * .304, .154, .036 + .081 * sitting)
      arm.scale.y = working ? 1.26 : drinking && i === 1 ? 1.36 : 1
      if (working) {
        const tap = s * Math.sin(17 * t)
        arm.rotation.set(-1.887 + .134 * tap, -.26 * s + .084 * Math.sin(5 * t), 0, 'YXZ')
      } else if (mode === 'sit') {
        arm.rotation.set(-.78 + .092 * breath, -.18 * s, .19 * s, 'YXZ')
      } else if (lifted) {
        arm.rotation.set(.19 * swing, 0, s * (.29 + .054 * breath))
      } else if (drinking && i === 1) {
        arm.rotation.set(-1.64 - .54 * sip, -.255 - .154 * sip, 0, 'YXZ')
      } else if (talking) {
        arm.rotation.set(-1.07 + s * .38 * Math.sin(t * 5), 0, s * (.48 + .24 * breath), 'ZXY')
      } else if (i === 1 && (mode === 'wave' || mode === 'wait')) {
        arm.rotation.set(-.45, 0, mode === 'wave' ? 2.29 + .35 * Math.sin(10 * t) : 1.31 + .08 * breath, 'ZXY')
      } else arm.rotation.set(.565 * stride * s - .122, 0, s * (.148 + .041 * breath))
      if (elapsed < .22) arm.quaternion.slerp(previousArm, 1 - ease)

      const kick = lifted ? .235 * Math.sin(6.1 * t + i * 2) : 0
      // The sofa seat projects farther than the desk chair. Bring feet over its lip.
      leg.scale.y = 1 + (working ? .22 : .55) * sitting
      leg.position.set(s * .134 - .065 * swing, (working ? .18 : .28) * sitting + .11 * Math.max(0, s * lift) - (lifted ? .046 : 0),
        (working ? .248 : .52) * sitting + .158 * stride * s - .25 * kick)
      leg.rotation.set(-.54 * sitting - .32 * stride * s + kick, .121 * s, 0)
    }
  }

  pose(0, 'idle', 1)
  return { root, pose }
}
