import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const turn = Math.PI * 2
type Point = [number, number, number]

// 烘焙固定家具，所有零件共用一个顶点色网格；按物体在地面的接触面铺软阴影。
class Furniture {
  private pieces: THREE.BufferGeometry[] = []
  private shadows: THREE.BufferGeometry[] = []

  private piece(geometry: THREE.BufferGeometry, color: number, at: Point, [rx, ry, rz]: Point) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry
    const tint = new THREE.Color(color)
    const colors = new Float32Array(g.attributes.position.count * 3)
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i)
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    g.deleteAttribute('uv')
    if (rx) g.rotateX(rx)
    if (ry) g.rotateY(ry)
    if (rz) g.rotateZ(rz)
    this.pieces.push(g.translate(...at))
  }

  box(color: number, at: Point, size: Point, radius = 0, rotate: Point = [0, 0, 0]) {
    this.piece(radius ? new RoundedBoxGeometry(...size, 1, radius) : new THREE.BoxGeometry(...size), color, at, rotate)
  }

  cylinder(color: number, at: Point, radius: number, height: number, base = radius, rotate: Point = [0, 0, 0]) {
    this.piece(new THREE.CylinderGeometry(radius, base, height, radius > .35 ? 36 : 12), color, at, rotate)
  }

  oval(color: number, at: Point, size: Point, tilt = 0) {
    this.piece(new THREE.SphereGeometry(1, 10, 7).scale(...size), color, at, [0, 0, tilt])
  }

  shade(x: number, y: number, z: number, rx: number, rz: number, alpha: number) {
    const g = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2).scale(rx, 1, rz).translate(x, y, z)
    const colors = new Float32Array(g.attributes.position.count * 4)
    colors[3] = alpha
    g.setAttribute('color', new THREE.BufferAttribute(colors, 4))
    this.shadows.push(g)
  }

  finish(parent: THREE.Group) {
    const mesh = new THREE.Mesh(mergeGeometries(this.pieces), new THREE.MeshLambertMaterial({ vertexColors: true }))
    parent.add(mesh)
    if (this.shadows.length) {
      const contact = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false })
      parent.add(new THREE.Mesh(mergeGeometries(this.shadows), contact))
    }
  }
}

function painting(w: number, h: number, width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  paint(ctx)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map }))
}

// 屋外天际线是一张本地生成的窗景，整片玻璃共用，并不依赖外部图像或网络。
function skyline(dark: boolean) {
  return painting(7.75, 2.55, 1024, 256, ctx => {
    ctx.scale(1, 256 / 336)
    const sky = ctx.createLinearGradient(0, 0, 0, 336)
    sky.addColorStop(0, dark ? '#1a204e' : '#79c7eb')
    sky.addColorStop(.63, dark ? '#875682' : '#ffe5b6')
    sky.addColorStop(1, dark ? '#ff925f' : '#ffa883')
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, 1024, 336)
    const glow = ctx.createRadialGradient(724, 135, 43, 724, 135, 185)
    glow.addColorStop(0, '#fff9cfbc')
    glow.addColorStop(1, '#ffe5b500')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, 1024, 336)
    ctx.fillStyle = '#fffad8'
    ctx.beginPath()
    ctx.arc(724, 135, 43, 0, turn)
    ctx.fill()
    ctx.fillStyle = dark ? '#ffffff8c' : '#fffce6b0'
    if (dark) {
      for (let i = 0; i < 68; i++) ctx.fillRect(i * 163 % 1024, i * i * 3 % 151, 3, 3)
    } else {
      for (const [x, y] of [[160, 67], [508, 111], [970, 60]]) {
        for (const shift of [-44, 0, 42]) {
          ctx.beginPath()
          ctx.ellipse(x + shift, y + Math.abs(shift) / 5, 49, shift ? 12 : 19, 0, 0, turn)
          ctx.fill()
        }
      }
    }
    for (let layer = 0; layer < 3; layer++) {
      ctx.fillStyle = (dark ? ['#62416c', '#39315e', '#25274b'] : ['#eeb89e', '#b8acb6', '#708ba1'])[layer]
      for (let i = 0, x = -15; x < 1024; i++) {
        const w = 30 + (i * 23 + layer * 13) % 49
        const y = 160 + layer * 43 + (i * 57 + layer * 19) % 72 - (i % 7 === 4 ? 60 : 0)
        ctx.fillRect(x, y, w, 336 - y)
        if (i % 3 === 1) ctx.fillRect(x + 9, y - 14, w - 20, 15)
        if (layer) {
          ctx.save()
          ctx.fillStyle = dark ? '#ffe5a8' : '#fff5d5a0'
          for (let dx = 6; dx < w - 7; dx += 13) {
            for (let dy = y + 9; dy < 336; dy += 16) {
              if ((dx + dy + i) % 5 < 2) ctx.fillRect(x + dx, dy, 6, 8)
            }
          }
          ctx.restore()
        }
        x += w + 2
      }
    }
  })
}

function floor(length: number, dark: boolean) {
  const plane = painting(13, length, 1024, 1024, ctx => {
    ctx.scale(1024 / 13, 1024 / length)
    ctx.fillStyle = dark ? '#47434b' : '#d5bda1'
    ctx.fillRect(0, 0, 13, length)
    const colors = dark ? ['#575359', '#59565c', '#565159'] : ['#f3e6d2', '#f7ead8', '#f6e8d5']
    for (let i = 0; i < length / .57; i++) {
      for (let j = -1; j < 5; j++) {
        ctx.fillStyle = colors[(i + j + 1) % 3]
        ctx.fillRect(j * 3.8 + (i * 1.55) % 3.8, i * .57, 3.79, .562)
      }
    }
    const shade = ctx.createLinearGradient(0, 0, 0, 2.3)
    shade.addColorStop(0, '#54291353')
    shade.addColorStop(1, '#54291300')
    ctx.fillStyle = shade
    ctx.fillRect(0, 0, 13, 2.3)
    const sun = ctx.createLinearGradient(0, 0, 0, 7.2)
    sun.addColorStop(0, dark ? '#ffa8752f' : '#fffee6be')
    sun.addColorStop(1, '#fffea300')
    ctx.fillStyle = sun
    ctx.transform(1, 0, -.36, 1, 0, 0)
    for (let x = 2.15; x < 9.85; x += 1.93) ctx.fillRect(x, .95, 1.8, 6)
  })
  plane.rotation.x = -Math.PI / 2
  plane.position.z = length / 2 - 4
  return plane
}

function plant(b: Furniture, x: number, z: number, y = 0, s = 1) {
  b.shade(x, y + .008, z, .72 * s, .59 * s, .33)
  b.cylinder(0xd48059, [x, y + .26 * s, z], .34 * s, .52 * s, .26 * s)
  b.cylinder(0xf7b88e, [x, y + .49 * s, z], .37 * s, .1 * s)
  b.cylinder(0x684735, [x, y + .54 * s, z], .31 * s, .02 * s)
  b.cylinder(0x866148, [x, y + .86 * s, z], .055 * s, .8 * s)
  for (const [dx, dy, dz, color] of [[0, 1.48, -.05, 0x75b780], [-.23, 1.24, 0, 0x469774], [.23, 1.1, .12, 0xa2ca72], [-.08, 1, .29, 0x347e64]]) {
    b.oval(color, [x + dx * s, y + dy * s, z + dz * s], [.32 * s, .56 * s, .29 * s], -dx * 3)
  }
}

function backdrop(dark: boolean) {
  const group = new THREE.Group()
  group.name = 'backdrop'
  const b = new Furniture()
  const trim = dark ? 0x707382 : 0xfff8e4
  const wall = dark ? 0x424858 : 0xf2e7cc
  b.box(wall, [0, 1.88, -4.14], [13, 3.95, .28], .07)
  b.box(trim, [0, .18, -3.92], [13, .36, .18])
  b.box(trim, [0, 2.2, -3.93], [8.07, 2.82, .17], .04)
  const view = skyline(dark)
  view.position.set(0, 2.2, -3.83)
  group.add(view)
  for (let x = -1.94; x < 2; x += 1.94) b.box(trim, [x, 2.2, -3.77], [.104, 2.65, .14])
  b.box(trim, [0, .87, -3.77], [8.24, .14, .47], .033)
  // 左边的挂钟与右边的吧台层板。
  b.cylinder(0x2e655b, [-5.15, 2.83, -3.9], .59, .2, .59, [Math.PI / 2, 0, 0])
  b.cylinder(0xfff9e5, [-5.15, 2.83, -3.78], .5, .05, .5, [Math.PI / 2, 0, 0])
  b.box(0x26474e, [-5.235, 2.91, -3.74], [.06, .27, .035], 0, [0, 0, .83])
  b.box(0x26474e, [-4.996, 2.96, -3.74], [.06, .42, .035], 0, [0, 0, -.89])
  b.box(0xbc865c, [5.18, 2.24, -3.75], [1.85, .1, .42])
  plant(b, 5.71, -3.7, 2.31, .49)
  for (let i = 0; i < 3; i++) b.cylinder([0x77a585, 0xfff0ca, 0xe19c6c][i], [4.56 + i * .29, 2.46, -3.71], .12, .33)
  b.finish(group)
  return group
}

function amenities(b: Furniture, dark: boolean) {
  const wood = dark ? 0x835e4a : 0xe2b17b
  const cream = dark ? 0x637579 : 0xfff7e6
  b.box(wood, [-5.14, .85, -3.47], [1.94, 1.68, .73], .055)
  for (let row = 0; row < 2; row++) {
    const y = .16 + .76 * row
    b.box(0x96674a, [-5.14, y + .33, -3.1], [1.71, .66, .048])
    for (let i = 0; i < 8; i++) {
      const color = [0x345d65, 0xe89c71, 0xfff5cf, 0x81ab8b, 0xf1c86f][(row + i) % 5]
      const h = .39 + .06 * ((i * 7 + row) % 4)
      b.box(color, [-5.85 + i * .197, y + h / 2, -3.04], [.17, h, .22])
    }
    b.box(wood, [-5.14, y - .04, -3.02], [1.94, .1, .26])
  }
  b.box(0x619787, [5.14, .53, -3.42], [1.94, 1.06, .84], .04)
  b.box(wood, [5.14, 1.1, -3.42], [2.05, .12, .97], .04)
  b.box(0x2e3c44, [4.84, 1.53, -3.4], [.87, .78, .67], .08)
  b.box(cream, [4.84, 1.78, -3.05], [.85, .27, .2], .05)
  b.cylinder(0xffddb2, [4.84, 1.33, -3.01], .13, .24)
  b.cylinder(0x8ac8b9, [5.64, 1.41, -3.37], .21, .49)
  b.cylinder(cream, [5.64, 1.68, -3.37], .22, .07)
  for (const side of [-1, 1]) {
    b.shade(side * 5.14, .008, -3.32, 1.55, .95, .44)
    plant(b, side * 5.82, -1.72, 0, side === 1 ? 1.14 : .92)
  }
}

function meeting(b: Furniture, z: number, dark: boolean) {
  b.cylinder(dark ? 0x346256 : 0x92baa0, [0, .012, z], 1.84, .024)
  b.cylinder(dark ? 0x407967 : 0xbcd8b3, [0, .028, z], 1.72, .013)
  b.shade(0, .039, z, 1.38, 1.35, .35)
  b.cylinder(0x865333, [0, .43, z], .24, .79, .45)
  b.cylinder(dark ? 0xcb8458 : 0xe9a771, [0, .82, z], 1.06, .13)
  for (let i = 0; i < 6; i++) {
    const a = (i + .5) * turn / 6
    const x = 1.53 * Math.cos(a), p = z + 1.53 * Math.sin(a)
    b.shade(x, .042, p, .44, .44, .36)
    b.cylinder(0xb98964, [x, .24, p], .14, .42, .2)
    b.cylinder(i % 3 ? 0x358771 : 0xf4b64e, [x, .46, p], .31, .14)
  }
  plant(b, 0, z, .896, .32)
  for (const side of [-1, 1]) {
    b.box(0xfff8ed, [side * .6, .904, z - side * .14], [.4, .025, .55], 0, [0, side * .34, 0])
  }
  for (const side of [-1, 1]) plant(b, side * 5.72, z + .73, 0, side === 1 ? .94 : 1.15)
}

export function createOfficeSpace(rows: number, dark: boolean): THREE.Group {
  const room = new THREE.Group()
  const last = (Math.max(1, rows) - 1) * 3.4
  const length = last + 9.6
  const b = new Furniture()
  b.box(dark ? 0x383a42 : 0xcdab85, [0, -.19, length / 2 - 4], [13, .37, length], .09)
  amenities(b, dark)
  meeting(b, last + 3.75, dark)
  b.finish(room)
  room.add(floor(length, dark), backdrop(dark))
  return room
}

// 工位原点与角色脚底重合，正面为 +Z。空闲和忙碌时共用同一组尺寸。
export function createDesk(active: boolean, dark: boolean): THREE.Group {
  const desk = new THREE.Group()
  const b = new Furniture()
  const oak = dark ? 0xb7805b : 0xe5ad79
  const paper = dark ? 0x878e9d : 0xfff9ef
  const sage = active ? 0x27b476 : 0x4e907e
  const metal = 0x3f565a
  if (active) {
    b.cylinder(0x47c687, [0, .013, .38], 1.24, .024)
    b.cylinder(dark ? 0x34635b : 0xc8ebc2, [0, .027, .38], 1.15, .012)
  }
  b.shade(.01, .039, .94, 1.6, .89, .28)
  b.shade(0, .04, -.01, .82, .65, .32)
  b.cylinder(metal, [0, .25, 0], .07, .31)
  for (let i = 0; i < 5; i++) {
    const a = i * turn / 5
    b.box(metal, [.2 * Math.sin(a), .12, .2 * Math.cos(a)], [.07, .07, .4], 0, [0, a, 0])
    b.cylinder(metal, [.39 * Math.sin(a), .085, .39 * Math.cos(a)], .064, .12)
  }
  b.box(sage, [0, .396, 0], [.83, .13, .76], .06)
  b.box(sage, [0, .77, -.395], [.85, .87, .14], .07, [-.12, 0, 0])

  b.box(oak, [0, .75, .915], [2.36, .116, .91], .049)
  b.box(paper, [-.98, .36, .915], [.13, .7, .77], .036)
  b.box(paper, [.83, .36, .915], [.55, .7, .78], .044)
  for (const y of [.28, .56]) b.box(metal, [.83, y, 1.312], [.21, .038, .034])
  b.shade(.83, .04, .92, .59, .74, .35)
  b.shade(-.98, .04, .92, .38, .76, .32)

  // 向左偏移的显示器让正视视角能看见角色，背面的小叶片徽标与待机灯可独立辨认。
  b.box(metal, [-.67, .832, 1.09], [.48, .046, .3], .022)
  b.box(metal, [-.67, .985, 1.17], [.095, .30, .09])
  b.box(metal, [-.67, 1.27, 1.08], [.96, .65, .105], .05)
  b.box(paper, [-.67, 1.27, 1.14], [.9, .58, .048], .022)
  b.box(active ? 0x17555b : 0x253540, [-.67, 1.27, 1.022], [.88, .56, .02])
  for (const s of [-1, 1]) b.oval(sage, [-.67 + s * .05, 1.32, 1.17], [.046, .098, .02], -s * .68)
  if (active) {
    for (let i = 0; i < 4; i++) b.box(i % 2 ? 0x85ecc2 : 0xffd17b, [-.54, 1.42 - i * .09, 1.008], [.26 + i % 2 * .22, .037, .012])
  }
  b.box(0x465355, [-.04, .839, .699], [.73, .06, .272], .022)
  b.box(0xcdd6cb, [-.04, .872, .619], [.34, .011, .05])
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 8; j++) b.box(0x9daaa6, [-.32 + j * .08, .872, .699 + i * .079], [.059, .011, .052])
  }
  b.oval(paper, [.49, .85, .697], [.081, .056, .127])
  b.box(sage, [.55, .837, 1.086], [.36, .058, .41], .02, [0, -.22, 0])
  b.cylinder(0xfdf6df, [.933, .93, .85], .12, .239, .108)
  b.cylinder(0x734533, [.933, 1.052, .85], .096, .009)
  b.shade(.93, .813, .86, .22, .2, .31)
  b.shade(-.66, .813, 1.09, .47, .31, .34)
  b.finish(desk)
  return desk
}
