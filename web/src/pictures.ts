import { deleteField, doc, onSnapshot, setDoc } from "firebase/firestore";
import { fs, uid } from "./firebase";
import { Store } from "./store";

/**
 * Pictures of people, by their id. All in one document, system/pictures: one read per start instead of one per person.
 * It may hold 1 MB, so they are small: enough for some 40 of them. Everyone changes their own. Those of groups are with the group.
 */
export const pictures = new Store<Record<string, string>>({});
const ref = doc(fs, "system", "pictures"), SIDE = 256, MAX = 24_000;

export const followPictures = () => onSnapshot(ref, (s) => pictures.set((s.data() as Record<string, string> | undefined) ?? {}), (e) => console.warn("pictures", e));
/** Only ever a picture, whatever is stored there. */
export const onlyPicture = (p: unknown) => (typeof p === "string" && p.startsWith("data:image/jpeg;base64,") ? p : undefined);

/** The middle of [file], small. */
export async function smallPicture(file: Blob): Promise<string> {
  const img = await createImageBitmap(file, { imageOrientation: "from-image" });
  const c = document.createElement("canvas"), g = c.getContext("2d")!, side = Math.min(img.width, img.height); // the middle of it
  c.width = c.height = SIDE;
  g.fillStyle = "#fff"; g.fillRect(0, 0, SIDE, SIDE);
  g.imageSmoothingQuality = "high";
  g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
  img.close();
  let url = "";
  for (let q = 0.8; q > 0.1 && (!url || url.length > MAX); q -= 0.15) url = c.toDataURL("image/jpeg", q);
  return url;
}
export const setMyPicture = (url?: string) => setDoc(ref, { [uid()]: url ?? deleteField() }, { merge: true });
