# Mr.Complément — refonte v32

Part de la v31 (refonte visuelle). La scène 3D, la porte, l'administration et le serveur ne changent pas. Tout est dans `public/index.html` : blocs CSS « v31 » et « v32 » à la fin du `<style>`, scripts « v31 » et « v32 » avant `</body>`, et quelques lignes dans le code du panier et de la 3D (repérées « v32 »).

## Nouveautés v32
- **Recherche** : champ en verre dans la barre du haut. On tape un nom, une marque ou une saveur (« créa », « vanille »…), on touche un résultat : le produit sort de l'étagère. Le champ s'efface quand un produit est sorti, pour laisser la place au bouton ✕.
- **Bouton ✕ (en haut à gauche)** : repose le produit sur l'étagère.
- **Saveurs / couleurs en puces** dans la fiche, au lieu du bouton rond qui les faisait défiler.
- **« Glisse le produit pour le faire tourner »** : indication au-dessus de la fiche (le produit tournait déjà au doigt).
- **Voir l'étiquette** (fiche complète et ordinateur) : l'étiquette entière du produit en grand, à faire glisser et à zoomer avec deux doigts. Elle utilise les images d'étiquette déjà présentes dans le site. Pas d'étiquette pour le shaker.
- **Vignettes** des produits dans le panier, les packs et la recherche.
- **Panier** : icône poubelle « Supprimer », choix **Livraison / Retrait en boutique**, champ **Quartier de livraison**. Le mode de réception et le quartier sont ajoutés au message WhatsApp.
- **Panier vide** : « Explorer l'étagère » en plus de « Voir les packs ».
- **Icônes** : −, +, ✕, poubelle, loupe, packs et panier au même dessin (Phosphor).

## À vérifier sur téléphone avant de publier
1. Ouvrir la porte, utiliser la recherche, toucher un résultat : le produit sort.
2. Changer de saveur avec les puces : le produit 3D et la fiche suivent.
3. Tirer la fiche vers le haut, puis « Voir l'étiquette ».
4. Ajouter au panier, choisir Livraison + quartier, commander : vérifier le message WhatsApp.

## Revenir en arrière
Redéployer la v31 (ou la v30 d'origine).
