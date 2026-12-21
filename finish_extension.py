"""Colour matching and motion-compensated blending for decoded RGB frames."""
import numpy as np
import torch


def tile_means(frame):
    import cv2
    rgb = frame.detach().cpu().float().numpy()
    means = cv2.resize(rgb, (32, 18), interpolation=cv2.INTER_AREA)
    red, green, blue = means.transpose(2, 0, 1)
    y = .2126 * red + .7152 * green + .0722 * blue
    return np.stack((219 * y, 224 * (blue - y) / 1.8556, 224 * (red - y) / 1.5748))


def colour_shifts(previous, extension):
    baseline = np.median([tile_means(frame) for frame in previous[-4:]], axis=0)
    difference = baseline - np.stack([tile_means(frame) for frame in extension[:9]])
    luma = difference[:, 0]
    stable = np.max(abs(luma - np.median(luma, axis=(1, 2), keepdims=True)), axis=0) < 9
    stable[4:16, 8:24] = False
    if stable.sum() < 32:
        return np.zeros((len(difference), 3))
    shifts = np.median(difference[:, :, stable], axis=2)
    if len(shifts) > 4:
        shifts[4:] = np.median(shifts[4:], axis=0)
    y, cb, cr = np.rint(shifts).T
    red = y / 219 + 1.5748 * cr / 224
    blue = y / 219 + 1.8556 * cb / 224
    green = (y / 219 - .2126 * red - .0722 * blue) / .7152
    return np.stack((red, green, blue), axis=1)


def blend_start(anchor, output, count):
    import cv2
    def rgb(frame):
        return np.ascontiguousarray(frame.detach().cpu().float().numpy())
    def grey(frame):
        return np.uint8(np.clip(frame @ np.array([.2126, .7152, .0722], np.float32), 0, 1) * 219 + 16)
    old = rgb(anchor)
    old_y = grey(old)
    yy, xx = np.indices(old_y.shape, dtype=np.float32)
    flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    for index in range(count):
        new = rgb(output[index])
        t = (index + 1) / (count + 1)
        t = t * t * (3 - 2 * t)
        start, end = old, new
        if min(old_y.shape) >= 16:
            new_y = grey(new)
            forward = flow.calc(old_y, new_y, None)
            backward = flow.calc(new_y, old_y, None)
            def warp(frame, field, amount):
                return cv2.remap(frame, xx - amount * field[..., 0], yy - amount * field[..., 1],
                                 cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
            start = warp(old, forward, t)
            end = warp(new, backward, 1 - t)
        output[index].copy_(torch.from_numpy(cv2.addWeighted(start, 1 - t, end, t, 0)))


def finish_extension(previous, frames, color_match, flow_transition, transition_frames):
    if not color_match and not flow_transition:
        return frames
    output = frames.clone()
    if color_match:
        shifts = colour_shifts(previous, frames)
        for index, frame in enumerate(output):
            shift = shifts[min(index, len(shifts) - 1)]
            if color_match == "fade":
                # Keep the original match at the seam, then return to raw RGB.
                if index >= 36:
                    break
                shift = shift * ((1 + np.cos(np.pi * index / 36)) / 2)
            frame.add_(frame.new_tensor(shift)).clamp_(0, 1)
    if flow_transition:
        blend_start(previous[-1], output, min(transition_frames, len(output)))
    return output
