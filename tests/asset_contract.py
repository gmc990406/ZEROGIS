"""Keep asset load-order contracts valid when production adds cache versions."""
import re
from urllib.parse import urlsplit, urlunsplit
def unversion_assets(document):
    def clean(match):
        parts=urlsplit(match.group(2))
        return match.group(1)+urlunsplit((parts.scheme,parts.netloc,parts.path,"",""))+match.group(3)
    return re.sub(r'(\b(?:src|href)=")([^"]+)(")',clean,document)
