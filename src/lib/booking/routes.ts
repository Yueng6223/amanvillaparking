export type ShuttleLocation = { id: string; name: string; is_airport: boolean };

export type ShuttleRoute = {
  id: string;
  origin: ShuttleLocation;
  destination: ShuttleLocation;
  estimated_duration_minutes: number;
  buffer_minutes: number;
  is_active?: boolean;
};
