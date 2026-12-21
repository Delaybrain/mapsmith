# Method: tuning in iterations

## 1. Starting point

- Fill in the car profile ([car-profile-template.md](car-profile-template.md)).
- Provide the **original file** and, if available, the map that is currently on the car.
- **Read the ECU** before anything is written. Only then is it clear what is really on the car. In the example, the read was identical to the expected map except for three checksums that the flash tool had corrected while writing.

## 2. Understand the file

- Find and frame the maps (axes, size, values). Mapsmith ([explorer](explorer/)) finds them automatically for many ECU types.
- Compare the original with the bought map (Mapsmith: open it as B): what was changed, and above all, what was **not** changed?
- **Always read axes from the file you are analysing.** Tuners shift axes too, not only values.
- **Look for copies.** Many ECUs have variant blocks with copies of the same limiters.

## 3. Reference logs with the current map

- Log plan: see [log-plan-template.md](log-plan-template.md).
- Few values per log, otherwise the sample rate drops too far.
- **Logs correct assumptions.** In the example, a suspected "step in the smoke limiter" turned out to be wrong. The surge came from the turbo, the overshoot from the turbo pre-control.

## 4. Analyse

- **The smallest limiter wins.** For each data point, work out which limiter is active. If the logged quantity matches the calculated limit, the model is right.
- Check the control loops: actual vs. target, and how much the controller has to add or remove compared with the pre-control. If it constantly corrects a lot, the pre-control does not match the hardware.
- Ask the driver about smoke, temperatures and how the car feels. Those are measurements too.

## 5. Build a draft

- **One hypothesis, one change.** Do not change three things in the same rpm range at once.
- **Honest instead of tricks:** release extra fuel through the limiters, not through injector timing. Otherwise the ECU calculates boost, injection timing and rail pressure for a quantity that is wrong.
- **Keep the protections:** derating for heat, overspeed and high vehicle speed stays as strong as the manufacturer intended. Raise only where the manufacturer does not reduce.
- **Keep a reserve** as long as EGT and lambda are not measured.
- Every draft is **checked by script**: only allowed tables changed? Nothing below the old value where it should not be? Copies identical? Checksum fields untouched?

## 6. Flash and log again

- The previous file always stays ready as a way back.
- Make the flash itself safe. Older ECUs that flash over a slow bus (Ford J1850 / SCP, for example, takes about 15 minutes) are sensitive to interruptions and noise: a battery charger or a strong battery on the car, the laptop on its own battery with sleep turned off, a short USB cable, good ground points, nothing else switched on.
- Drive gently at first: watch for warning lights, limp mode and stored faults.
- Define abort criteria before the drive.
- Then the same logs as before, so the comparison is fair.

## 7. Repeat

The example took five rounds (E1 to E3, two of them revisions). After that, the final map gets a descriptive file name.
