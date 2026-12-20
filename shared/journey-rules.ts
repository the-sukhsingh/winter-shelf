export interface JourneyNote { text: string; shareName: boolean; updatedAt: string }
export interface JourneyNoteInput { text: string; shareName: boolean; expectedVersion: number }
export interface JourneyEntry {
  entryId: string; returnedAt: string;
  note?: { text: string; updatedAt: string; readerName?: string };
}
