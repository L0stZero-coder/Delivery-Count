"""Bounded decoding for streamed uploads from an HTTPS gateway."""
from tempfile import SpooledTemporaryFile


def decode_chunked(stream, limit):
    body = SpooledTemporaryFile(max_size=1024*1024)
    total = 0
    try:
        while True:
            line = stream.readline(8193)
            if len(line)>8192 or not line.endswith(b'\r\n'):
                raise ValueError('Invalid streamed upload header.')
            size = line[:-2].split(b';',1)[0]
            if not size or len(size)>16 or any(char not in b'0123456789abcdefABCDEF' for char in size):
                raise ValueError('Invalid streamed upload size.')
            size = int(size,16)
            if not size:
                trailer_bytes = 0
                while True:
                    trailer = stream.readline(8193)
                    trailer_bytes += len(trailer)
                    if not trailer.endswith(b'\r\n') or trailer_bytes>16384:
                        raise ValueError('Invalid streamed upload trailer.')
                    if trailer==b'\r\n':
                        body.seek(0)
                        return body,total
            if total+size>limit:
                raise OverflowError('File is too large. Maximum file size is 100 MB.')
            remaining = size
            while remaining:
                value = stream.read(min(65536,remaining))
                if not value:
                    raise ValueError('The streamed upload ended before the complete file arrived.')
                body.write(value)
                remaining -= len(value)
            total += size
            if stream.read(2)!=b'\r\n':
                raise ValueError('Invalid streamed upload boundary.')
    except BaseException:
        body.close()
        raise
