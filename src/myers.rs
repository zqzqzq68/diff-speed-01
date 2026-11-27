//! diff-speed-01: the Myers core of the entry, compiled to WebAssembly.
//!
//! The JavaScript side interns the two texts' lines to small integers and
//! hands the two id arrays to `diff` here; this module runs Myers's greedy
//! search on them and writes the edit script back as flat [kind, count,
//! ...] runs (0 kept, 1 deleted, 2 inserted). The JavaScript side renders
//! the patch from those runs. The search is the competition's rule: the
//! common prefix and suffix are already trimmed by the caller, and here,
//! for d = 0, 1, 2, ... edits and each diagonal k = x - y from -d to d in
//! steps of 2, the furthest point on k is one old line past the furthest
//! (d-1)-point on k - 1 (a deletion) or one new line past the furthest
//! (d-1)-point on k + 1 (an insertion), whichever lies further into the
//! old text, and the deletion when both reach the same point; a move
//! past the end of either text is no candidate, no edge diagonal is
//! pruned, and from that point the path follows every line equal in
//! both as far as it goes. The first path to reach both ends is the
//! script, rebuilt by walking the stored levels back down.
//!
//! The furthest points are kept as u16, one past the point (0 is a dead
//! diagonal), which halves the buffer against i32; a case with more than
//! 65534 old lines is refused here (-2) and the caller falls back to its
//! JavaScript search. The hot loops read through raw pointers: every
//! index they touch is in range by the guards around it (the diagonal
//! guards for the buffer, the bounds checks for the two id arrays), and
//! the buffer's length always covers the level being read or written.

use std::alloc::{alloc, dealloc, Layout};

/// Allocate `size` bytes for the caller (the JavaScript side) and hand back
/// the pointer; the memory is freed with [`free_mem`].
#[no_mangle]
pub extern "C" fn alloc_mem(size: usize) -> *mut u8 {
    unsafe {
        let layout = Layout::from_size_align(size, 8).unwrap();
        alloc(layout)
    }
}

/// Free memory handed out by [`alloc_mem`].
#[no_mangle]
pub extern "C" fn free_mem(ptr: *mut u8, size: usize) {
    unsafe {
        let layout = Layout::from_size_align(size, 8).unwrap();
        dealloc(ptr, layout);
    }
}

/// The edit script of `a` into `b`, both slices of interned line ids.
///
/// `a_ptr`/`a_len` and `b_ptr`/`b_len` are the two id arrays; `out_ptr`
/// takes the flat run list, [kind, count, ...] with kind 0 kept, 1
/// deleted, 2 inserted. Returns how many i32 values were written, -1
/// when the output would not fit the caller's buffer (the caller sizes
/// it at 4 * (a_len + b_len + 1) values, which always fits: the run list
/// holds at most 2 * (a_len + b_len) + 2 pairs), or -2 when the old text
/// has more than 65534 lines.
#[no_mangle]
pub extern "C" fn diff(
    a_ptr: *const i32,
    a_len: i32,
    b_ptr: *const i32,
    b_len: i32,
    out_ptr: *mut i32,
) -> i32 {
    let n = a_len as usize;
    let m = b_len as usize;
    if n > 65534 {
        return -2;
    }
    let a = unsafe { std::slice::from_raw_parts(a_ptr, n) };
    let b = unsafe { std::slice::from_raw_parts(b_ptr, m) };
    let out = unsafe { std::slice::from_raw_parts_mut(out_ptr, 4 * (n + m + 1)) };
    let ap = a.as_ptr();
    let bp = b.as_ptr();

    // One flat buffer: level d starts at d*d and holds 2d+1 entries,
    // diagonal k at d*d + k + d, each entry one past its furthest x (0 is
    // a dead diagonal). The buffer is grown without zeroing (set_len):
    // every entry the search reads was written by an earlier level
    // first, so no uninitialized slot is read.
    let mut cap: usize = 4096;
    let mut buf: Vec<u16> = Vec::with_capacity((cap + 1) * (cap + 1));
    unsafe { buf.set_len((cap + 1) * (cap + 1)) };
    let grow = |buf: &mut Vec<u16>, cap: &mut usize, d: usize| {
        if d <= *cap {
            return;
        }
        let mut nc = *cap;
        while nc < d {
            nc *= 2;
        }
        buf.reserve((nc + 1) * (nc + 1) - buf.len());
        unsafe { buf.set_len((nc + 1) * (nc + 1)) };
        *cap = nc;
    };

    let mut x: i32 = 0;
    let mut y: i32 = 0;
    while (x as usize) < n && (y as usize) < m && unsafe { *ap.add(x as usize) == *bp.add(y as usize) } {
        x += 1;
        y += 1;
    }
    buf[0] = (x + 1) as u16;
    let mut dist: i32 = 0;
    let mut kend: i32 = 0;
    if x as usize != n || y as usize != m {
        'outer: for d in 1.. {
            grow(&mut buf, &mut cap, d);
            let dd = d as i32;
            let base = d * d;
            let pbase = (d - 1) * (d - 1);
            let bufp = buf.as_mut_ptr();
            let mut k: i32 = -dd;
            while k <= dd {
                let mut xd: i32 = -1;
                let mut xi: i32 = -1;
                if k > -dd {
                    let raw = unsafe { *bufp.add(pbase + (k + dd - 2) as usize) };
                    if raw != 0 {
                        let t = raw as i32;
                        if t as usize <= n {
                            xd = t;
                        }
                    }
                }
                if k < dd {
                    let raw = unsafe { *bufp.add(pbase + (k + dd) as usize) };
                    if raw != 0 {
                        let t = raw as i32 - 1;
                        if t - k <= m as i32 {
                            xi = t;
                        }
                    }
                }
                let mut xx: i32;
                if xd >= 0 && xi >= 0 {
                    xx = if xd >= xi { xd } else { xi };
                } else if xd >= 0 {
                    xx = xd;
                } else if xi >= 0 {
                    xx = xi;
                } else {
                    unsafe { *bufp.add(base + (k + dd) as usize) = 0 };
                    k += 2;
                    continue;
                }
                let mut yy = xx - k;
                while (xx as usize) < n && (yy as usize) < m && unsafe { *ap.add(xx as usize) == *bp.add(yy as usize) } {
                    xx += 1;
                    yy += 1;
                }
                unsafe { *bufp.add(base + (k + dd) as usize) = (xx + 1) as u16 };
                if xx as usize == n && yy as usize == m {
                    dist = dd;
                    kend = k;
                    break 'outer;
                }
                k += 2;
            }
        }
    }

    // Walk the stored levels back down, collecting the script in reverse.
    // bk holds flat [kind, count, ...] pairs, last step first.
    let bufp = buf.as_ptr();
    let mut bk: Vec<i32> = Vec::with_capacity(2 * (2 * dist as usize + 2));
    let mut k = kend;
    let mut cx: i32 = n as i32;
    let mut d = dist;
    while d >= 1 {
        let pbase = (d as usize - 1) * (d as usize - 1);
        let dd = d as i32;
        let mut xd: i32 = -1;
        let mut xi: i32 = -1;
        if k > -dd {
            let raw = unsafe { *bufp.add(pbase + (k + dd - 2) as usize) };
            if raw != 0 {
                let t = raw as i32;
                if t as usize <= n {
                    xd = t;
                }
            }
        }
        if k < dd {
            let raw = unsafe { *bufp.add(pbase + (k + dd) as usize) };
            if raw != 0 {
                let t = raw as i32 - 1;
                if t - k <= m as i32 {
                    xi = t;
                }
            }
        }
        let is_del: bool;
        if xd >= 0 && xi >= 0 {
            is_del = xd >= xi;
        } else if xd >= 0 {
            is_del = true;
        } else {
            is_del = false;
        }
        let px = if is_del {
            (unsafe { *bufp.add(pbase + (k + dd - 2) as usize) }) as i32 - 1
        } else {
            (unsafe { *bufp.add(pbase + (k + dd) as usize) }) as i32 - 1
        };
        let pre_x = if is_del { px + 1 } else { px };
        let snake = cx - pre_x;
        if snake > 0 {
            bk.push(0);
            bk.push(snake);
        }
        bk.push(if is_del { 1 } else { 2 });
        bk.push(1);
        cx = px;
        k = if is_del { k - 1 } else { k + 1 };
        d -= 1;
    }
    let first = unsafe { *bufp.add(0) } as i32 - 1;
    if first > 0 {
        bk.push(0);
        bk.push(first);
    }
    // Reverse into the output, merging runs of one kind.
    let mut w: usize = 0;
    let mut i = bk.len();
    while i >= 2 {
        i -= 2;
        let kind = bk[i];
        let count = bk[i + 1];
        if w >= 2 && out[w - 2] == kind {
            out[w - 1] += count;
        } else {
            out[w] = kind;
            out[w + 1] = count;
            w += 2;
        }
    }
    w as i32
}
