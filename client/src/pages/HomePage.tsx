// "/": what a guest sees if they find the app (the box lists apps on its games page). Nothing
// about anyone's loans: those are for staff only.

import { bgUrl } from "@bargames/sdk/client";
import { useVenue } from "../useVenue";
import { useGameName } from "../useGameName";

export function HomePage() {
  useVenue();
  const name = useGameName();
  return (
    <div className="page center home">
      <h1>{name}</h1>
      <p className="lead">Need a phone charger, a cue ball or a blanket?</p>
      <p className="muted">Ask the staff at the bar. They'll lend it to you and keep track until it comes back.</p>
      <p className="staff-links">
        Staff: <a href={bgUrl("/desk")}>Lending desk</a> · <a href={bgUrl("/admin")}>Items and settings</a>
      </p>
    </div>
  );
}
