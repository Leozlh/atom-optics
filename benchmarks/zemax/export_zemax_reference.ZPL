! ============================================================================
! Zemax OpticStudio ZPL Macro: Export Neutral-Atom Optical Benchmark Reference
! Usage:
!   1. Run `python3 benchmarks/zemax/run_benchmark.py --export-zmx` on Mac.
!   2. Copy `benchmarks/zemax/zmx/*.zmx` to a folder accessible by OpticStudio
!      (or point BASE$ below to that folder).
!   3. Execute this ZPL macro in OpticStudio (Programming -> Execute ZPL Macro).
!   4. Copy the generated `zemax_reference.json` back to `benchmarks/zemax/`.
! ============================================================================

FORMAT 12.6
BASE$ = $PATHNAME() + "\zmx\"
OUT$  = $PATHNAME() + "\zemax_reference.json"

OUTPUT OUT$
PRINT "{"

FOR i, 1, 4, 1
    IF (i == 1) THEN C$ = "01_ac254_100_doublet"
    IF (i == 2) THEN C$ = "02_fluor_tube_lens_300"
    IF (i == 3) THEN C$ = "03_rydberg_dual_color"
    IF (i == 4) THEN C$ = "04_open_na047_atom_obj"

    F$ = BASE$ + C$ + ".zmx"
    LOADLENS F$
    UPDATE ALL

    ! Paraxial effective focal length at primary wavelength (mm)
    efl = OPEV(OCOD("EFFL"), 0, 1, 0, 0, 0, 0)
    ! On-axis (field 1) & edge (last field) RMS spot radius (mm -> um)
    nfld = NFLD()
    rms0_um = OPEV(OCOD("RSCE"), 0, 1, 1, 0, 0, 0) * 1000.0
    rmse_um = OPEV(OCOD("RSCE"), 0, 1, nfld, 0, 0, 0) * 1000.0
    ! On-axis RMS wavefront error (waves)
    opd0 = OPEV(OCOD("RWCE"), 0, 1, 1, 0, 0, 0)
    ! Axial chromatic shift between wave 1 and wave 2 (mm -> um)
    dchr_um = OPEV(OCOD("AXCL"), 0, 1, 2, 0, 0, 0) * 1000.0

    COMMA$ = ","
    IF (i == 4) THEN COMMA$ = ""

    PRINT "  \"", C$, "\": {"
    PRINT "    \"efl_mm\": ", efl, ","
    PRINT "    \"rms_axis_um\": ", rms0_um, ","
    PRINT "    \"rms_edge_um\": ", rmse_um, ","
    PRINT "    \"opd_axis_waves\": ", opd0, ","
    PRINT "    \"d_chr_um\": ", dchr_um
    PRINT "  }", COMMA$
NEXT

PRINT "}"
OUTPUT SCREEN
PRINT "Done! Reference written to: ", OUT$
