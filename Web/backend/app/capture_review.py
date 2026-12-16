"""Temporary crop previews and conservative technical checks, before inference.

This is not an anatomical detector or a clinically validated quality model.
Frozen preprocessing/inference files are imported unchanged.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

from .errors import InputQualityError
from .preprocessing import (
    _read_model_rgb, _original_crop_for_features, propose_nail_region,
    extract_nail, extract_palm, extract_yema, PALM_FRAME_FRACTIONS,
)

POLICY_VERSION = 'capture-review-20261106.1'
REVIEW_TTL = 900


def file_digests(paths):
    result = {}
    for name, path in paths.items():
        with Path(path).open('rb') as stream:
            result[name] = hashlib.file_digest(stream, 'sha256').hexdigest()
    return result


def pipeline_fingerprint(model):
    from .inference import source_sha
    parts = [POLICY_VERSION, model.sha, source_sha(__file__),
             source_sha(Path(__file__).with_name('preprocessing.py')),
             source_sha(Path(__file__).with_name('inference.py'))]
    return hashlib.sha256('|'.join(parts).encode()).hexdigest()


class ReviewReceipts:
    """Signed review bound to evaluation, exact bytes, pipeline and expiry; no storage."""
    def __init__(self, secret: bytes):
        self.key = hmac.digest(secret, b'hemovia-capture-review-v1', 'sha256')

    def issue(self, evaluation_id, digests, fingerprint, *, now=None):
        expires = int(time.time() if now is None else now) + REVIEW_TTL
        payload = {'evaluation':str(evaluation_id), 'files':digests,
                   'pipeline':fingerprint, 'expires':expires}
        body = base64.urlsafe_b64encode(json.dumps(payload,sort_keys=True,separators=(',',':')).encode()).rstrip(b'=').decode()
        signature = hmac.new(self.key,body.encode(),'sha256').hexdigest()
        return body+'.'+signature, expires

    def verify(self, token, evaluation_id, digests, fingerprint, *, now=None):
        try:
            if not token or len(token)>4096: return False
            body, signature = token.split('.')
            expected = hmac.new(self.key,body.encode(),'sha256').hexdigest()
            if not hmac.compare_digest(signature,expected): return False
            payload = json.loads(base64.urlsafe_b64decode(body+'='*(-len(body)%4)))
            current = time.time() if now is None else now
            return (payload['evaluation']==str(evaluation_id) and payload['files']==digests
                    and payload['pipeline']==fingerprint and current<payload['expires']<=current+REVIEW_TTL)
        except (ValueError,TypeError,KeyError,UnicodeError):
            return False

    def verify_final(self, token, evaluation_id, digests, fingerprint):
        if not token.startswith('{'):
            return self.verify(token, evaluation_id, digests, fingerprint)
        try:
            parts = json.loads(token) if len(token) <= 4096 else None
        except ValueError:
            return False
        return (isinstance(parts, dict) and parts.keys() == digests.keys()
                and all(isinstance(parts[name], str) and
                        self.verify(parts[name], evaluation_id, {name: digest}, fingerprint)
                        for name, digest in digests.items()))


def image_data(rgb):
    image = Image.fromarray(np.asarray(rgb,dtype=np.uint8))
    stream = io.BytesIO(); image.save(stream,format='PNG')
    return 'data:image/png;base64,'+base64.b64encode(stream.getvalue()).decode()


def model_pixels(rgb):
    """Exact RGB pixels before the encoder's float normalization (inference.py)."""
    return np.asarray(Image.fromarray(np.asarray(rgb,dtype=np.uint8)).resize((256,256),Image.Resampling.BILINEAR))


def inside_region(rgb):
    h,w = rgb.shape[:2]
    return rgb[int(.10*h):max(int(.10*h)+2,int(.72*h)),int(.30*w):max(int(.30*w)+2,int(.70*w))]


def context_image(rgb, bbox, inner=False):
    canvas=Image.fromarray(np.asarray(rgb,dtype=np.uint8)).copy()
    draw=ImageDraw.Draw(canvas); x0,y0,x1,y1=bbox
    draw.rectangle((x0,y0,x1-1,y1-1),outline='#ffd166',width=3)
    if inner:
        w,h=x1-x0,y1-y0
        draw.rectangle((x0+int(.30*w),y0+int(.10*h),x0+int(.70*w)-1,y0+int(.72*h)-1),outline='#50d9ec',width=2)
    return image_data(np.asarray(canvas))


def photo_checks(rgb):
    """Reject grossly unusable crops, not skin tone or a learned diagnosis."""
    gray=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)
    contrast=float(np.std(gray)); sharpness=float(cv2.Laplacian(gray,cv2.CV_64F).var())
    dark=float(np.mean(gray<=5)); clipped=float(np.mean(gray>=250))
    issues=[]
    if min(rgb.shape[:2])<16:
        issues.append('La región es demasiado pequeña. Acerca la cámara sin cortar la mano.')
    if dark>.95 or clipped>.95:
        issues.append('La región está casi completamente oscura o sobreexpuesta. Ajusta la iluminación.')
    elif contrast<1.5:
        issues.append('La región es prácticamente uniforme. Comprueba que la mano esté dentro del recorte.')
    elif sharpness<2.0:
        issues.append('No se aprecia suficiente detalle en la región. Enfoca y repite la captura.')
    return issues, {'contrast':round(contrast,3),'sharpness':round(sharpness,3)}


def nail_review(path, model):
    _,rgb=_read_model_rgb(path)
    proposal=propose_nail_region(rgb)
    item={'label':'Uñas','issues':[],'previews':[],
          'instruction':'Confirma que el detalle contiene la uña esperada, nítida y completa. Si muestra piel, fondo u otra zona, repite la fotografía.'}
    if proposal['status']!='proposed':
        item['previews']=[{'label':'Fotografía recibida','image':image_data(rgb)}]
        item['issues']=['No se localizó una región central suficiente. Centra el dedo y repite la fotografía.']
        return item
    bbox=proposal['bbox']; h,w=rgb.shape[:2]
    _,canvas,_=extract_nail(path)
    crop_coords=tuple(round(v*224) for v in model.bundle['nail_crop'])
    dino=model_pixels(np.asarray(Image.fromarray(canvas).crop(crop_coords)))
    feature_crop=_original_crop_for_features(path,proposal['normalized_bbox'],width=128)
    color=inside_region(feature_crop)
    item['previews']=[
        {'label':'Región propuesta · borde amarillo','image':context_image(rgb,bbox)},
        {'label':'Detalle que recibe el modelo','image':image_data(dino)},
        {'label':'Zona usada para medidas de color','image':image_data(color)},
    ]
    x0,y0,x1,y1=bbox; tip=y0+int(.025*h); cx=(x0+x1)/2
    if tip<=.215*h or tip>=.76*h or cx<=.38*w or cx>=.62*w:
        item['issues'].append('La región está junto al límite de búsqueda. Centra el dedo y deja visible su extremo superior.')
    issues,metrics=photo_checks(color); item['issues'].extend(issues)
    item['metrics']=metrics; item['bbox_normalized']=list(proposal['normalized_bbox'])
    return item


def palm_review(path):
    _,quality,frames=extract_palm(path,return_frames=True)
    capture=cv2.VideoCapture(str(path),cv2.CAP_FFMPEG,[cv2.CAP_PROP_N_THREADS,1])
    item={'label':'Palma','issues':[],'previews':[],
          'instruction':'En los tres momentos, la zona amarilla debe contener la palma y la zona azul debe quedar sobre ella. Si se sale del recorte, repite el video.'}
    rois=[]
    try:
        total=int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        for index,fraction in enumerate(PALM_FRAME_FRACTIONS):
            capture.set(cv2.CAP_PROP_POS_FRAMES,round(fraction*(total-1)))
            ok,frame=capture.read()
            if not ok: raise InputQualityError('No se pudo preparar la vista previa de palma.')
            rgb=cv2.cvtColor(frame,cv2.COLOR_BGR2RGB); nh,nw=rgb.shape[:2]
            scale=min(1.,512/max(nh,nw))
            if scale<1:rgb=cv2.resize(rgb,(round(nw*scale),round(nh*scale)),interpolation=cv2.INTER_AREA)
            h,w=rgb.shape[:2]; bbox=(int(.18*w),int(.35*h),int(.72*w),int(.85*h))
            x0,y0,x1,y1=bbox; roi=rgb[y0:y1,x0:x1]
            issues,_=photo_checks(inside_region(roi))
            item['issues'].extend(f'Momento {int(fraction*100)} %: {msg}' for msg in issues)
            item['previews'].extend([
                {'label':f'Encuadre al {int(fraction*100)} % · amarillo/azul','image':context_image(rgb,bbox,inner=True)},
                {'label':f'Recorte del modelo al {int(fraction*100)} %','image':image_data(model_pixels(frames[index]))},
            ])
            rois.append(cv2.resize(roi,(32,32)).astype(float))
    finally:capture.release()
    if max(float(np.abs(a-b).mean()/255) for a,b in zip(rois,rois[1:]))>.35:
        item['issues'].append('Los tres momentos cambian demasiado. Mantén la palma y la cámara estables y repite el video.')
    item['frames_reviewed']=quality['frames_reviewed']
    return item


def fingertip_review(path):
    features,quality=extract_yema(path)
    capture=cv2.VideoCapture(str(path),cv2.CAP_FFMPEG,[cv2.CAP_PROP_N_THREADS,1])
    item={'label':'Yema','issues':[],'previews':[],
          'instruction':'Confirma que la yema cubre la región amarilla durante toda la ventana, sin separarse de la cámara. Estas vistas son ejemplos de la misma ventana analizada.'}
    try:
        total=int(capture.get(cv2.CAP_PROP_FRAME_COUNT)); fps=capture.get(cv2.CAP_PROP_FPS)
        start=min(total-1,max(0,round(max(0.,(total/fps-8)/2)*fps)))
        limit=min(round(8*fps),total-start)
        for fraction in (0.,.5,1.):
            index=start+round(fraction*(limit-1));capture.set(cv2.CAP_PROP_POS_FRAMES,index)
            ok,frame=capture.read()
            if not ok:raise InputQualityError('No se pudo preparar la vista previa de yema.')
            rgb=cv2.cvtColor(frame,cv2.COLOR_BGR2RGB);h,w=rgb.shape[:2]
            bbox=(int(.30*w),int(.30*h),int(.70*w),int(.70*h));x0,y0,x1,y1=bbox
            roi=rgb[y0:y1,x0:x1]
            if np.mean(roi[:,:,0]>=254)>.98:
                item['issues'].append('La señal roja está saturada. Evita exceso de luz o presión y repite el video.')
            scale=min(1.,384/max(h,w)); small=cv2.resize(rgb,(round(w*scale),round(h*scale)))
            scaled=tuple(round(v*scale) for v in bbox)
            item['previews'].extend([
                {'label':f'Región de señal · {index/fps:.1f} s','image':context_image(small,scaled)},
                {'label':f'Detalle usado para la señal · {index/fps:.1f} s',
                 'image':image_data(cv2.resize(roi,(32,32),interpolation=cv2.INTER_AREA))},
            ])
    finally:capture.release()
    if features['yema_r_ac_std']<.00001:
        item['issues'].append('La señal es prácticamente constante. Comprueba la posición de la yema y repite el video.')
    item['samples_reviewed']=quality['samples_reviewed']
    return item


def inspect_captures(paths, model):
    items={}
    for name,extractor in [('nails',lambda p:nail_review(p,model)),('palm',palm_review),('fingertip',fingertip_review)]:
        if name not in paths:
            continue
        try: items[name]=extractor(paths[name])
        except InputQualityError as exc:
            items[name]={'label':{'nails':'Uñas','palm':'Palma','fingertip':'Yema'}[name],
                         'issues':[str(exc)],'previews':[],'instruction':'Repite o reemplaza esta captura antes de continuar.'}
        items[name]['issues']=list(dict.fromkeys(items[name]['issues']))
        items[name]['status']='rejected' if items[name]['issues'] else 'review_required'
    return {'status':'rejected' if any(i['issues'] for i in items.values()) else 'review_required',
            'policy_version':POLICY_VERSION,'modalities':items,
            'notice':'Controles técnicos preliminares. No verifican anatomía ni calidad clínica; revisa visualmente cada región.'}
