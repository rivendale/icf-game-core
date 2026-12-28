import {
  BackSide,
  type BufferGeometry,
  type ColorRepresentation,
  DataTexture,
  Mesh,
  MeshBasicMaterial,
  NearestFilter,
  RedFormat,
  UnsignedByteType,
  Vector3,
} from "three";

export type HexColor = `#${string}`;

export interface FiveHexPalette {
  name: string;
  ink: HexColor;
  paper: HexColor;
  accent: HexColor;
  danger: HexColor;
  support: HexColor;
}

export interface InkOutlineOptions {
  color?: ColorRepresentation;
  thickness?: number;
  scale?: number;
  name?: string;
}

/**
 * Creates a crisp inverted-hull BackSide outline mesh aligned to `geometry`.
 */
export function createInkOutlineMesh(
  geometry: BufferGeometry,
  options: InkOutlineOptions = {}
): Mesh<BufferGeometry, MeshBasicMaterial> {
  const material = new MeshBasicMaterial({
    color: options.color ?? "#1a171e",
    side: BackSide,
  });
  const outline = new Mesh(geometry, material);
  const scale = options.scale ?? 1 + (options.thickness ?? 0.03);
  outline.scale.setScalar(scale);

  if (!geometry.boundingBox) {
    geometry.computeBoundingBox();
  }
  if (geometry.boundingBox && !geometry.boundingBox.isEmpty()) {
    const center = geometry.boundingBox.getCenter(new Vector3());
    // Translate so scaling expands symmetrically around the geometry's bounding center.
    outline.position.copy(center).multiplyScalar(1 - scale);
  }

  outline.castShadow = false;
  outline.receiveShadow = false;
  if (options.name) {
    outline.name = options.name;
  }
  return outline;
}

/**
 * Generates a NearestFilter, non-mipmapped 1D stepped toon gradient DataTexture.
 */
export function createSteppedGradientMap(steps: number | Uint8Array = 4): DataTexture {
  let data: Uint8Array;
  if (steps instanceof Uint8Array) {
    data = steps;
  } else {
    const count = Math.max(2, Math.floor(steps));
    data = new Uint8Array(count);
    for (let i = 0; i < count; i += 1) {
      data[i] = Math.round((i / (count - 1)) * 255);
    }
  }

  const tex = new DataTexture(data, data.length, 1, RedFormat, UnsignedByteType);
  tex.minFilter = NearestFilter;
  tex.magFilter = NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
