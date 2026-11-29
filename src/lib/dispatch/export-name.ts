export function tripsPdfFilename(from: string, to: string) {
  return `AmanVilla_Shuttle_Trips_${from}${from === to ? "" : `_to_${to}`}.pdf`;
}
