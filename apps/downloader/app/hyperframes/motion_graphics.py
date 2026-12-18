MOTION_GRAPHICS_SKILLS_REVISION = "229022ebca76972e119e36ada23a1648d51665ab"
OPENMOTION_REVISION = "8f550c3a371f972ac4987dd47ed0456ebde275cf"


def motion_graphics_guidance(output: dict, *, scope: str) -> str:
    """Adapt the Motion Graphics Skill Pack to Klipmatic's rendering contract."""
    rules = [
        f"Motion direction adapted from Charlie Hills's Motion Graphics Skill Pack ({MOTION_GRAPHICS_SKILLS_REVISION}).",
        "Make the first three seconds carry a concrete hook and show meaningful content on the opening frame.",
        "Give each scene one focal point and one purposeful change. Use motion to direct attention, then hold the result long enough to read.",
        "Write in the user's language and preserve supplied names, dates, figures and exact wording. Use supplied brand cues and owned images. With no brand cues, choose a coherent palette for the subject.",
        "Use a clear hierarchy, generous spacing and short copy. Keep typewriter reveals, ornamental glow and repetitive bouncing out of the default treatment.",
        "Check the opening, the middle of each scene and the final frame for cut-off text, overlap, weak contrast and changed facts. Use the supported output settings and primitives in this request.",
        f"Apply the OpenMotion Director, Motion Craft, and Production guidance ({OPENMOTION_REVISION}).",
        "Plan a visible state change when motion can express the idea. Move the subject, the meaningful text, or the relationship between them. Hold the result so it can be read.",
        "Carry the viewer's attention through each cut with a related subject, composition, or purposeful change of focus. Vary the shot hierarchy when the idea changes. Avoid repeating the same heading and card scaffold.",
        "Set a distinct job for headline and supporting type. Fit the actual words and script with the available faces, using shorter copy or a new beat before sacrificing legibility.",
        "On revisions, protect established facts, assets, style and kept timing. Review the affected scene and both neighboring cut points.",
    ]
    if (output.get("width"), output.get("height")) == (1080, 1920):
        rules.append("For Auto portrait layouts keep essential copy and logos in x=72–960 and y=360–1420 at 1080×1920.")
    if scope in ("new", "change"):
        rules.append("Apply these rules only to the requested layer. Preserve the surrounding scene and the supplied layer scope.")
    return "\n".join(rules)
