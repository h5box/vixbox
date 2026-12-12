import { describe, expect, it } from "vitest";
import { probe } from "./probe";

// PIL 出的 37×23 小图（只留到文件头够用的地方，JPEG 是整张）
const FIXTURES: Record<string, string> = {
  png: "iVBORw0KGgoAAAANSUhEUgAAACUAAAAXCAYAAACMLIalAAAAOklEQVR4nO3OoQEAIAgAQSCayc7q6C5g+Cbhbw==",
  gif: "R0lGODdhJQAXAIEAAAoUHgAAAAAAAAAAACwAAAAAJQAXAEAIMQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFiw==",
  "webp VP8L": "UklGRh4AAABXRUJQVlA4TBEAAAAvJIAFEAdQiirUo4CBiOh/AAA=",
  "webp VP8": "UklGRjwAAABXRUJQVlA4IDAAAAAwAwCdASolABcAPtFmrFEoJaQipWgBABoJaQDQGA8KnQ4AAP7xCl7RY3F2kQ==",
  "webp VP8X": "UklGRmAAAABXRUJQVlA4WAoAAAAQAAAAJAAAFgAAQUxQSAoAAAABBw==",
  jpg: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6/+b9//j/2wBDASstLTw1PHZBQXb4pYyl+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj/wAARCAAXACUDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDJooopiCiiigAooooAKKKKACiiigAooooA/9k=",
};

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

describe("认图", () => {
  it.each(Object.entries(FIXTURES))("%s", (name, b64) => {
    expect(probe(bytes(b64))).toEqual({ type: name.split(" ")[0], width: 37, height: 23 });
  });

  it("认不出的不收", () => {
    expect(probe(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(probe(new Uint8Array([0xff, 0xd8, 0x00]))).toBeNull();
    expect(probe(new Uint8Array())).toBeNull();
  });
});
